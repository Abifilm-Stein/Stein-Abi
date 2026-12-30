import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { open, rename, rm, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Store } from './store.js';

/**
 * The originals, as plain files on this machine.
 *
 * Uploads speak the resumable protocol of Google Cloud Storage (PUT with
 * Content-Range, 308 plus Range while incomplete), because the browser code
 * already speaks it. Downloads go through links that are signed, limited to one
 * file and expire, exactly like the signed URLs before.
 */

const NAME = /^media\/[0-9a-f-]{36}(\.[a-z0-9]{1,8})?$/;

/** Largest accepted request body. The browser sends 6 MiB chunks. */
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024;

/** Only these are sent with their own type. The uploader chooses the stored
 * type, so anything else (HTML, SVG) must never be rendered by a browser. */
const SAFE_TYPE = /^(image\/(jpeg|png|gif|webp|heic|heif|avif|bmp)|video\/[a-z0-9.+-]{1,60})$/;

export interface StoredFile {
  name: string;
  size: number;
  contentType: string;
  userId: string;
  originalFilename: string;
  createdAt: number;
}

interface UploadRow {
  id: string;
  name: string;
  size: number;
  received: number;
}

export type ChunkResult =
  | { status: 200 }
  | { status: 308; received: number }
  | { status: 400 | 404 };

export class DiskFullError extends Error {}

export class FileStore {
  private readonly busy = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: Store,
    private readonly dataDir: string,
    private readonly signingSecret: string,
    private readonly minFreeBytes: number,
  ) {
    mkdirSync(join(dataDir, 'media'), { recursive: true, mode: 0o700 });
    mkdirSync(join(dataDir, 'uploads'), { recursive: true, mode: 0o700 });
    store.sql.exec(`
      CREATE TABLE IF NOT EXISTS files (
        name TEXT PRIMARY KEY, size INTEGER NOT NULL, content_type TEXT NOT NULL,
        user_id TEXT NOT NULL, original_filename TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS uploads (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, size INTEGER NOT NULL,
        received INTEGER NOT NULL DEFAULT 0, content_type TEXT NOT NULL,
        user_id TEXT NOT NULL, original_filename TEXT NOT NULL, touched_at INTEGER NOT NULL
      );
    `);
  }

  private path(name: string): string {
    if (!NAME.test(name)) throw new Error('bad file name');
    return join(this.dataDir, name);
  }
  private partPath(id: string): string {
    return join(this.dataDir, 'uploads', id);
  }

  /* ---------- upload ---------- */

  async openUpload(input: {
    name: string;
    size: number;
    contentType: string;
    userId: string;
    originalFilename: string;
  }): Promise<string> {
    this.path(input.name);
    const disk = await statfs(this.dataDir);
    // Space other running uploads were promised but have not filled yet.
    const promised = Number(
      this.store.sql.prepare('SELECT COALESCE(SUM(size - received), 0) AS n FROM uploads').get()!['n'],
    );
    if (disk.bavail * disk.bsize - promised - input.size < this.minFreeBytes) {
      throw new DiskFullError('not enough space');
    }
    const id = randomUUID();
    this.store.sql
      .prepare(
        `INSERT INTO uploads (id, name, size, content_type, user_id, original_filename, touched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name, input.size, input.contentType, input.userId, input.originalFilename, Date.now());
    return id;
  }

  /** One request at a time per upload, so a retry cannot overtake a late chunk. */
  async receive(id: string, contentRange: string, body: Uint8Array): Promise<ChunkResult> {
    const previous = this.busy.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.receiveNow(id, contentRange, body));
    this.busy.set(id, run);
    try {
      return await run;
    } finally {
      if (this.busy.get(id) === run) this.busy.delete(id);
    }
  }

  private async receiveNow(id: string, contentRange: string, body: Uint8Array): Promise<ChunkResult> {
    const upload = this.store.sql
      .prepare('SELECT id, name, size, received FROM uploads WHERE id = ?')
      .get(id) as unknown as UploadRow | undefined;
    if (!upload) return { status: 404 };

    const range = /^bytes (?:\*|(\d+)-(\d+))\/(\d+)$/.exec(contentRange);
    if (!range || Number(range[3]) !== upload.size) return { status: 400 };
    // Finished before, but the answer got lost.
    if (upload.received === upload.size) return { status: 200 };
    if (range[1] === undefined) return { status: 308, received: upload.received };

    const start = Number(range[1]);
    if (Number(range[2]) >= upload.size || body.length !== Number(range[2]) - start + 1) {
      return { status: 400 };
    }
    // Wrong position: say where to continue instead of writing a gap.
    if (start !== upload.received) return { status: 308, received: upload.received };

    const received = start + body.length;
    const file = await open(this.partPath(id), start === 0 ? 'w' : 'r+', 0o600);
    try {
      let done = 0;
      while (done < body.length) {
        done += (await file.write(body, done, body.length - done, start + done)).bytesWritten;
      }
      await file.sync();
    } finally {
      await file.close();
    }

    if (received < upload.size) {
      this.store.sql
        .prepare('UPDATE uploads SET received = ?, touched_at = ? WHERE id = ?')
        .run(received, Date.now(), id);
      return { status: 308, received };
    }

    await rename(this.partPath(id), this.path(upload.name));
    this.store.atomic(() => {
      this.store.sql
        .prepare(
          `INSERT INTO files (name, size, content_type, user_id, original_filename, created_at)
           SELECT name, size, content_type, user_id, original_filename, ? FROM uploads WHERE id = ?`,
        )
        .run(Date.now(), id);
      // The row stays until cleanup, so a repeated last chunk still gets a 200.
      this.store.sql
        .prepare('UPDATE uploads SET received = size, touched_at = ? WHERE id = ?')
        .run(Date.now(), id);
    });
    return { status: 200 };
  }

  /* ---------- stored files ---------- */

  info(name: string): StoredFile | undefined {
    const row = this.store.sql.prepare('SELECT * FROM files WHERE name = ?').get(name);
    if (!row) return undefined;
    return {
      name: String(row['name']),
      size: Number(row['size']),
      contentType: String(row['content_type']),
      userId: String(row['user_id']),
      originalFilename: String(row['original_filename']),
      createdAt: Number(row['created_at']),
    };
  }

  list(): { name: string; createdAt: number }[] {
    return this.store.sql
      .prepare('SELECT name, created_at FROM files')
      .all()
      .map((row) => ({ name: String(row['name']), createdAt: Number(row['created_at']) }));
  }

  async head(name: string, length: number): Promise<Buffer> {
    const file = await open(this.path(name), 'r');
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, 0);
      return buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }

  async delete(name: string): Promise<void> {
    await rm(this.path(name), { force: true });
    this.store.sql.prepare('DELETE FROM files WHERE name = ?').run(name);
  }

  /** Uploads that stopped halfway, and the records of finished ones. */
  async deleteStaleUploads(olderThanHours: number): Promise<number> {
    const rows = this.store.sql
      .prepare('SELECT id FROM uploads WHERE touched_at < ?')
      .all(Date.now() - olderThanHours * 3_600_000);
    for (const row of rows) {
      await rm(this.partPath(String(row['id'])), { force: true });
      this.store.sql.prepare('DELETE FROM uploads WHERE id = ?').run(String(row['id']));
    }
    return rows.length;
  }

  /* ---------- signed links ---------- */

  private signature(name: string, expires: number): Buffer {
    return createHmac('sha256', this.signingSecret).update(`file-link\n${name}\n${expires}`).digest();
  }

  /** Path and query of a link that works for `minutes`. */
  link(name: string, minutes: number): string {
    const expires = Math.floor(Date.now() / 1000) + minutes * 60;
    return `/files/${name}?expires=${expires}&signature=${this.signature(name, expires).toString('base64url')}`;
  }

  isValidLink(name: string, expires: string, signature: string): boolean {
    if (!NAME.test(name) || !/^\d{1,12}$/.test(expires)) return false;
    if (Number(expires) < Date.now() / 1000) return false;
    const given = Buffer.from(signature, 'base64url');
    const expected = this.signature(name, Number(expires));
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  /** Answer with the file, or the requested part of it (needed to seek in videos). */
  async respond(name: string, rangeHeader: string | undefined, headOnly = false): Promise<Response> {
    const info = this.info(name);
    const size = info ? await stat(this.path(name)).then((s) => s.size, () => -1) : -1;
    if (!info || size < 0) return new Response('Nicht gefunden.', { status: 404 });

    const headers = new Headers({
      'Content-Type': SAFE_TYPE.test(info.contentType) ? info.contentType : 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'private, max-age=3600',
      'Accept-Ranges': 'bytes',
    });

    let start = 0;
    let end = size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader ?? '');
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), end);
      } else {
        start = Math.max(0, size - Number(range[2]));
      }
      if (start > end) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      }
      status = 206;
      headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    headers.set('Content-Length', String(end - start + 1));
    if (headOnly) return new Response(null, { status, headers });
    const stream = createReadStream(this.path(name), { start, end });
    return new Response(Readable.toWeb(stream) as ReadableStream, { status, headers });
  }
}

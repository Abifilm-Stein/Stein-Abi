import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The whole API against a temporary data folder, without any network. */

const dir = mkdtempSync(join(tmpdir(), 'steinabi-'));
const ORIGIN = 'https://steinabi.test';
let app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let db: import('./store.js').Store;
let files: import('./files.js').FileStore;
let FileStoreClass: typeof import('./files.js').FileStore;
let anna = '';
let ben = '';
let team = '';
const CODE_ANNA = 'ABCDEFGHJKMN';
const CODE_BEN = 'BCDEFGHJKMNP';

const json = (path: string, token: string, method = 'GET', body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeAll(async () => {
  Object.assign(process.env, {
    DATA_DIR: dir, PUBLIC_URL: 'https://api.test', STORAGE_BUCKET: 'b', SESSION_SECRET: 's'.repeat(40),
    HASH_SALT: 'salt', ALLOWED_ORIGINS: ORIGIN, PORT: '18099', MIN_FREE_BYTES: '1', ACCOUNT_FILES_PER_DAY: '20', STATS_TOKEN: 't'.repeat(40),
  });
  const { hashPassword, hashCode } = await import('./session.js').then(async (m) => {
    return { hashPassword: m.hashPassword, hashCode: m.hashCode };
  });
  const { env } = await import('./env.js');
  (env.teamUsers as Record<string, string>)['julia'] = await hashPassword('geheim');
  ({ app } = await import('./index.js'));
  ({ db } = await import('./db.js'));
  ({ files } = await import('./media.js'));
  ({ FileStore: FileStoreClass } = await import('./files.js'));
  for (const [id, code, name] of [['anna', CODE_ANNA, 'Anna'], ['ben', CODE_BEN, 'Ben']] as const) {
    await db.collection('users').doc(id).set({
      username: name, email: '', profileImageUrl: '', schoolClass: 'Q2', codeHash: await hashCode(code),
      codeHint: code.slice(0, 4), revoked: false, createdAt: '2026-11-01T00:00:00.000Z', listNumber: id === 'anna' ? 1 : 2,
    });
  }
  const login = async (code: string) =>
    ((await (await json('/session', '', 'POST', { code })).json()) as { token: string }).token;
  anna = await login(CODE_ANNA);
  ben = await login(CODE_BEN);
  team = ((await (await json('/auth/sign-in', '', 'POST', { username: 'Julia', password: 'geheim' })).json()) as { token: string }).token;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function photo(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size).map((_, i) => i % 251);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
}

async function open(token: string, size: number, contentType = 'image/jpeg') {
  const response = await json('/media/uploads', token, 'POST', { filename: 'Foto.JPG', contentType, sizeBytes: size });
  expect(response.status).toBe(200);
  const { sessionUri, storagePath } = (await response.json()) as { sessionUri: string; storagePath: string };
  const url = new URL(sessionUri);
  expect(url.searchParams.get('name')).toBe(storagePath);
  return { path: url.pathname + url.search, storagePath };
}
const put = (path: string, range: string, body?: Uint8Array<ArrayBuffer>) =>
  app.request(path, { method: 'PUT', headers: { 'Content-Range': range, Origin: ORIGIN }, ...(body ? { body } : {}) });

async function upload(token: string, bytes: Uint8Array<ArrayBuffer>, contentType?: string): Promise<string> {
  const { path, storagePath } = await open(token, bytes.length, contentType);
  expect((await put(path, `bytes 0-${bytes.length - 1}/${bytes.length}`, bytes)).status).toBe(200);
  const response = await json('/media', token, 'POST', {
    storagePath, category: 'Sonstiges', grade: 'Q2', consentPersons: true, consentPrivacy: true,
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

describe('sign in', () => {
  it('accepts the code and the team password, and nothing else', async () => {
    expect(anna && ben && team).toBeTruthy();
    expect((await json('/session', '', 'POST', { code: 'ABCDEFGHJKMP' })).status).toBe(401);
    expect((await json('/auth/sign-in', '', 'POST', { username: 'julia', password: 'x' })).status).toBe(401);
    expect((await json('/admin/media', anna)).status).toBe(403);
    expect((await json('/media/mine', team)).status).toBe(401);
  });
});

describe('upload', () => {
  it('continues after an interruption and ignores a wrong position', async () => {
    const bytes = photo(1000);
    const { path, storagePath } = await open(anna, 1000);
    const empty = await put(path, 'bytes */1000');
    expect([empty.status, empty.headers.get('Range')]).toEqual([308, null]);

    const first = await put(path, 'bytes 0-399/1000', bytes.slice(0, 400));
    expect([first.status, first.headers.get('Range')]).toEqual([308, 'bytes=0-399']);
    expect(first.headers.get('Access-Control-Expose-Headers')).toBe('Range');
    const gap = await put(path, 'bytes 600-999/1000', bytes.slice(600));
    expect([gap.status, gap.headers.get('Range')]).toEqual([308, 'bytes=0-399']);
    expect((await put(path, 'bytes 400-999/1000', bytes.slice(400, 900))).status).toBe(400);
    expect((await put(path, 'bytes 400-1000/1001', bytes.slice(400))).status).toBe(400);

    expect((await put(path, 'bytes 400-999/1000', bytes.slice(400))).status).toBe(200);
    expect((await put(path, 'bytes 400-999/1000', bytes.slice(400))).status).toBe(200);
    expect((await put(path, 'bytes */1000')).status).toBe(200);
    expect(await files.head(storagePath, 1000)).toEqual(Buffer.from(bytes));
    expect((await put('/uploads/unbekannt?name=x', 'bytes */1000')).status).toBe(404);
  });

  it('allows the browser preflight for chunks', async () => {
    const response = await app.request('/uploads/x', {
      method: 'OPTIONS',
      headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-range' },
    });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Content-Range');
  });

  it('rejects a foreign upload, an unfinished one and a file that is no photo', async () => {
    const consent = { category: 'x', grade: 'Q2', consentPersons: true, consentPrivacy: true };
    const unfinished = await open(anna, 100);
    expect((await json('/media', anna, 'POST', { ...consent, storagePath: unfinished.storagePath })).status).toBe(404);
    const own = await open(anna, 100);
    await put(own.path, 'bytes 0-99/100', photo(100));
    expect((await json('/media', ben, 'POST', { ...consent, storagePath: own.storagePath })).status).toBe(403);
    const text = await open(anna, 100);
    await put(text.path, 'bytes 0-99/100', new Uint8Array(100).fill(65));
    expect((await json('/media', anna, 'POST', { ...consent, storagePath: text.storagePath })).status).toBe(400);
    expect(files.info(text.storagePath)).toBeUndefined();
  });

  it('refuses an upload when the disk would get too full', async () => {
    const full = new FileStoreClass(db, dir, 'x', Number.MAX_SAFE_INTEGER);
    await expect(
      full.openUpload({ name: `media/${'0'.repeat(36)}`, size: 1, contentType: '', userId: 'a', originalFilename: '' }),
    ).rejects.toThrow('not enough space');
  });
});

describe('files', () => {
  it('are only visible to the owner and the team, through a signed link', async () => {
    const bytes = photo(500);
    const id = await upload(anna, bytes);
    expect((await json(`/media/${id}/url`, ben)).status).toBe(404);
    expect((await json(`/admin/media/${id}/url`, team)).status).toBe(200);

    const { url } = (await (await json(`/media/${id}/url`, anna)).json()) as { url: string };
    const link = url.replace('https://api.test', '');
    const whole = await app.request(link);
    expect([whole.status, whole.headers.get('Content-Type')]).toEqual([200, 'image/jpeg']);
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(bytes);

    const part = await app.request(link, { headers: { Range: 'bytes=100-199' } });
    expect([part.status, part.headers.get('Content-Range')]).toEqual([206, 'bytes 100-199/500']);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.slice(100, 200));
    expect((await app.request(link, { headers: { Range: 'bytes=900-' } })).status).toBe(416);

    const path = link.split('?')[0]!;
    expect((await app.request(path)).status).toBe(403);
    expect((await app.request(link.replace(/expires=\d+/, 'expires=99999999999'))).status).toBe(403);
    expect((await app.request('/files/media/..%2Fsteinabi.db?expires=99999999999&signature=x')).status).toBe(403);
    expect(files.isValidLink(path.slice(7), '1', 'x')).toBe(false);
  });

  it('never sends the uploader-chosen type of something that is no photo or video', async () => {
    const id = await upload(anna, photo(50), 'text/html');
    const { url } = (await (await json(`/media/${id}/url`, anna)).json()) as { url: string };
    const response = await app.request(url.replace('https://api.test', ''));
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream');
  });

  it('are listed newest first with a readable date, and deleted from disk', async () => {
    const id = await upload(ben, photo(60));
    const newer = await upload(ben, photo(61));
    const mine = (await (await json('/media/mine', ben)).json()) as { id: string; createdAt: string; storageUrl: string }[];
    expect(mine.map((m) => m.id)).toEqual([newer, id]);
    expect(Number.isNaN(Date.parse(mine[0]!.createdAt))).toBe(false);
    const before = readdirSync(join(dir, 'media')).length;
    expect((await json(`/media/${id}`, anna, 'DELETE')).status).toBe(403);
    expect((await json(`/media/${id}`, ben, 'DELETE')).status).toBe(204);
    expect(readdirSync(join(dir, 'media')).length).toBe(before - 1);
  });
});

describe('team', () => {
  it('assigns a portrait that only the shown person sees', async () => {
    const id = await upload(anna, photo(70));
    expect((await json(`/admin/media/${id}/subject`, team, 'PUT', { listNumber: 2, confirm: true })).status).toBe(200);
    expect(((await (await json('/media/of-me', ben)).json()) as { id: string }[]).map((m) => m.id)).toEqual([id]);
    expect((await json(`/media/${id}/url`, ben)).status).toBe(200);
    expect(((await (await json('/admin/accounts', team)).json()) as unknown[]).length).toBe(2);
  });

  it('keeps one open withdrawal per file and blocks its use', async () => {
    const id = await upload(anna, photo(80));
    const ask = () => json(`/media/${id}/withdrawal`, anna, 'POST', { reason: 'Bitte nicht' });
    const answers = (await Promise.all([ask(), ask(), ask()])).map((r) => r.status).sort();
    expect(answers).toEqual([201, 409, 409]);
    expect((await json(`/admin/media/${id}`, team, 'PATCH', { reviewStatus: 'verwendet' })).status).toBe(409);
    const [request] = (await (await json('/admin/withdrawals', team)).json()) as { id: string }[];
    expect((await json(`/admin/withdrawals/${request!.id}`, team, 'PATCH', { status: 'erledigt' })).status).toBe(204);
    expect((await json(`/media/${id}/url`, anna)).status).toBe(404);
  });
});

describe('limits and cleanup', () => {
  it('counts parallel requests correctly', async () => {
    const { consumeQuotas } = await import('./db.js');
    const results = await Promise.all(
      Array.from({ length: 30 }, () => db.runTransaction((tx) => consumeQuotas(tx, [{ key: 'q', limit: 10 }]))),
    );
    expect(results.filter(Boolean).length).toBe(10);
  });

  it('writes nothing when a transaction fails', async () => {
    const a = db.collection('t').doc('a');
    await expect(
      db.runTransaction(async (tx) => {
        tx.set(a, { x: 1 });
        tx.update(db.collection('t').doc('fehlt'), { x: 1 });
      }),
    ).rejects.toThrow();
    expect((await a.get()).exists).toBe(false);
  });

  it('removes old unconfirmed files and keeps confirmed and new ones', async () => {
    const { deleteOrphanedObjects } = await import('./media.js');
    const id = await upload(ben, photo(90));
    const orphan = await open(ben, 100);
    await put(orphan.path, 'bytes 0-99/100', photo(100));
    const fresh = await open(ben, 100);
    await put(fresh.path, 'bytes 0-99/100', photo(100));
    db.sql.prepare('UPDATE files SET created_at = 0 WHERE name != ?').run(fresh.storagePath);
    await deleteOrphanedObjects(24);
    expect(files.info(orphan.storagePath)).toBeUndefined();
    expect(files.info(fresh.storagePath)).toBeDefined();
    expect((await json(`/media/${id}/url`, ben)).status).toBe(200);
    db.sql.exec('UPDATE uploads SET touched_at = 0');
    expect(await files.deleteStaleUploads(24)).toBeGreaterThan(0);
    expect(readdirSync(join(dir, 'uploads'))).toEqual([]);
  });

  it('gives totals to the dashboard only, and never a person', async () => {
    for (const token of ['', 'x'.repeat(40), team, anna]) expect((await json('/internal/stats', token)).status).toBe(403);
    await upload(anna, photo(700));
    const response = await json('/internal/stats', 't'.repeat(40));
    expect(response.status).toBe(200);
    const text = await response.text();
    const stats = JSON.parse(text);
    expect(stats.media.total).toBe((await db.collection('media').count().get()).data().count);
    expect(stats.media.total).toBe(stats.media.photos + stats.media.videos);
    expect(stats.accounts).toMatchObject({ total: 2, students: 2, teamLogins: 1 });
    expect(stats.storage.recordsWithoutFile).toBe(0);
    expect(stats.backup).toBeNull();
    for (const secret of ['Anna', 'Ben', 'julia', 'Foto', 'scrypt', 'salt', 'ABCD', 's'.repeat(40)]) expect(text).not.toContain(secret);
  });
});

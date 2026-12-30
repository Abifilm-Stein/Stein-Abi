/**
 * Take over an export of the Google project (Firestore REST documents, bucket
 * listing, bucket files) into DATA_DIR.
 *
 *   node dist/import-export.js <export folder>
 *
 * Replaces the database content completely, so it can be repeated for the final
 * sync. Refuses to run once files exist here that the export does not know,
 * because that means the server has already been in use. Checks every file against
 * the size and MD5 that Google recorded.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { copyFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { FileStore } from './files.js';
import { Store, Timestamp } from './store.js';

type Value = Record<string, any>;

function value(v: Value): unknown {
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v['booleanValue'];
  if ('integerValue' in v) return Number(v['integerValue']);
  if ('doubleValue' in v) return Number(v['doubleValue']);
  if ('stringValue' in v) return v['stringValue'];
  if ('timestampValue' in v) {
    const text = String(v['timestampValue']);
    const fraction = /\.(\d+)Z$/.exec(text)?.[1] ?? '';
    return new Timestamp(Math.floor(Date.parse(text) / 1000), Number(fraction.padEnd(9, '0')));
  }
  if ('arrayValue' in v) return (v['arrayValue'].values ?? []).map(value);
  if ('mapValue' in v) return fields(v['mapValue'].fields ?? {});
  throw new Error(`unknown value type: ${Object.keys(v).join()}`);
}
const fields = (f: Record<string, Value>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(f).map(([k, v]) => [k, value(v)]));

async function md5(path: string): Promise<string> {
  const hash = createHash('md5');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('base64');
}

async function main(): Promise<void> {
  const source = process.argv[2];
  const dataDir = process.env['DATA_DIR'];
  if (!source || !dataDir) throw new Error('DATA_DIR=<ziel> node dist/import-export.js <export-ordner>');
  const read = (name: string) => JSON.parse(readFileSync(join(source, name), 'utf8'));

  const store = new Store(dataDir);
  const files = new FileStore(store, dataDir, 'unused', 0);
  const objects: Value[] = read('objects.json');
  const known = new Set(objects.map((o) => o['name']));
  const extra = files.list().filter((f) => !known.has(f.name));
  if (extra.length) throw new Error(`${extra.length} Dateien hier sind nicht im Export. Abbruch, nichts geaendert.`);

  mkdirSync(join(dataDir, 'media'), { recursive: true, mode: 0o700 });
  for (const o of objects) {
    const target = join(dataDir, o['name']);
    if (existsSync(target) && (await stat(target)).size === Number(o['size']) && (await md5(target)) === o['md5Hash']) continue;
    await copyFile(join(source, 'bucket', o['name']), target + '.part');
    if ((await md5(target + '.part')) !== o['md5Hash']) throw new Error(`Pruefsumme falsch: ${o['name']}`);
    await rename(target + '.part', target);
  }

  const counts: Record<string, number> = {};
  store.atomic(() => {
    store.sql.exec('DELETE FROM documents; DELETE FROM files; DELETE FROM uploads;');
    for (const name of ['users', 'media', 'withdrawalRequests', 'rateLimits']) {
      const docs: Value[] = read(`firestore/${name}.json`);
      for (const doc of docs) store.write(name, String(doc['name']).split('/').pop()!, fields(doc['fields'] ?? {}));
      counts[name] = docs.length;
    }
    const insert = store.sql.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?)');
    for (const o of objects) {
      insert.run(
        o['name'], Number(o['size']), o['contentType'] ?? 'application/octet-stream',
        o['metadata']?.['userId'] ?? '', o['metadata']?.['originalFilename'] ?? '', Date.parse(o['timeCreated']),
      );
    }
  });

  let broken = 0;
  for (const { id, data } of store.readAll('media')) {
    const info = files.info(String(data['storageUrl']).replace(/^gs:\/\/[^/]+\//, ''));
    if (!info || info.size !== data['fileSize']) {
      broken++;
      console.error(`Eintrag ohne passende Datei: ${id}`);
    }
  }
  console.log(JSON.stringify({ ...counts, files: objects.length, broken }));
  if (broken) process.exitCode = 1;
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});

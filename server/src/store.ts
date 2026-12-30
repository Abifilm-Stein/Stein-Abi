import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Document store on SQLite with the small part of the Firestore interface this
 * API uses. The routes were written against Firestore; keeping its shape means
 * the access rules in index.ts did not have to be rewritten for the move.
 *
 * Differences that matter:
 *  - one process owns the file. All writes and transactions run one after the
 *    other through `exclusive`, so a transaction never has to be retried.
 *  - queries read the whole collection and filter in memory. That is fine for
 *    one year group (hundreds of accounts, thousands of files).
 */

export class Timestamp {
  constructor(
    readonly _seconds: number,
    readonly _nanoseconds: number,
  ) {}

  static fromDate(date: Date): Timestamp {
    const ms = date.getTime();
    const seconds = Math.floor(ms / 1000);
    return new Timestamp(seconds, (ms - seconds * 1000) * 1e6);
  }

  static now(): Timestamp {
    return Timestamp.fromDate(new Date());
  }

  /** ISO text for the browser, which declares these fields as strings. */
  toJSON(): string {
    return this.toDate().toISOString();
  }

  toDate(): Date {
    return new Date(this._seconds * 1000 + Math.floor(this._nanoseconds / 1e6));
  }
}

class Sentinel {
  constructor(
    readonly kind: 'now' | 'increment',
    readonly amount = 0,
  ) {}
}

export const FieldValue = {
  serverTimestamp: (): unknown => new Sentinel('now'),
  increment: (amount: number): unknown => new Sentinel('increment', amount),
};

type Fields = Record<string, unknown>;

/** Marks a timestamp inside the stored JSON. */
const TS = '$ts';

function encode(value: unknown): unknown {
  if (value instanceof Date) return encode(Timestamp.fromDate(value));
  if (value instanceof Timestamp) return { [TS]: [value._seconds, value._nanoseconds] };
  if (value instanceof Sentinel) throw new Error('FieldValue is only allowed at the top level');
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, encode(v)]),
    );
  }
  return value;
}

function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    const ts = (value as Fields)[TS];
    if (Array.isArray(ts)) return new Timestamp(Number(ts[0]), Number(ts[1]));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decode(v)]));
  }
  return value;
}

/** Apply `changes` on top of `current`, resolving serverTimestamp and increment. */
function merge(current: Fields, changes: Fields): Fields {
  const result = { ...current };
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    if (value instanceof Sentinel) {
      result[key] =
        value.kind === 'now' ? Timestamp.now() : Number(current[key] ?? 0) + value.amount;
    } else {
      result[key] = value;
    }
  }
  return result;
}

/** Order of two field values. Timestamps by time, everything else natively. */
function compare(a: unknown, b: unknown): number {
  if (a instanceof Timestamp && b instanceof Timestamp) {
    return a._seconds - b._seconds || a._nanoseconds - b._nanoseconds;
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const [x, y] = [String(a), String(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}

export class DocumentSnapshot {
  constructor(
    readonly ref: DocumentReference,
    private readonly fields: Fields | undefined,
  ) {}
  get id(): string {
    return this.ref.id;
  }
  get exists(): boolean {
    return this.fields !== undefined;
  }
  /** Untyped on purpose, like in Firestore: the callers know the document type. */
  data(): any {
    return this.fields;
  }
  get(field: string): unknown {
    return this.fields?.[field];
  }
}

export interface QuerySnapshot {
  docs: DocumentSnapshot[];
  size: number;
}

type Write = () => void;

export class DocumentReference {
  constructor(
    private readonly store: Store,
    readonly collection: string,
    readonly id: string,
  ) {}

  async get(): Promise<DocumentSnapshot> {
    return new DocumentSnapshot(this, this.store.read(this.collection, this.id));
  }
  set(data: object, options: { merge?: boolean } = {}): Promise<void> {
    return this.store.exclusive(() => this.applySet(data, options));
  }
  update(data: object): Promise<void> {
    return this.store.exclusive(() => this.applyUpdate(data));
  }
  delete(): Promise<void> {
    return this.store.exclusive(() => this.store.remove(this.collection, this.id));
  }

  /* The apply* methods run inside `exclusive` or a transaction commit. */

  applySet(data: object, options: { merge?: boolean } = {}): void {
    const current = options.merge ? this.store.read(this.collection, this.id) : undefined;
    this.store.write(this.collection, this.id, merge(current ?? {}, data as Fields));
  }
  applyCreate(data: object): void {
    if (this.store.read(this.collection, this.id)) throw new Error('already-exists');
    this.applySet(data);
  }
  applyUpdate(data: object): void {
    const current = this.store.read(this.collection, this.id);
    if (!current) throw new Error('not-found');
    this.store.write(this.collection, this.id, merge(current, data as Fields));
  }
}

interface QueryState {
  filters: [field: string, value: unknown][];
  order?: { field: string; descending: boolean };
  max?: number;
  fields?: string[];
}

export class Query {
  constructor(
    protected readonly store: Store,
    protected readonly name: string,
    private readonly state: QueryState = { filters: [] },
  ) {}

  private with(change: Partial<QueryState>): Query {
    return new Query(this.store, this.name, { ...this.state, ...change });
  }
  where(field: string, _operator: '==', value: unknown): Query {
    return this.with({ filters: [...this.state.filters, [field, value]] });
  }
  orderBy(field: string, direction: 'asc' | 'desc' = 'asc'): Query {
    return this.with({ order: { field, descending: direction === 'desc' } });
  }
  limit(max: number): Query {
    return this.with({ max });
  }
  select(...fields: string[]): Query {
    return this.with({ fields });
  }

  async get(): Promise<QuerySnapshot> {
    const { filters, order, max, fields } = this.state;
    let rows = this.store
      .readAll(this.name)
      .filter(({ data }) => filters.every(([field, value]) => data[field] === value));
    if (order) {
      const sign = order.descending ? -1 : 1;
      rows = rows
        // Like Firestore: a document without the field is not in the result.
        .filter(({ data }) => data[order.field] !== undefined)
        .sort((a, b) => sign * compare(a.data[order.field], b.data[order.field]));
    }
    if (max !== undefined) rows = rows.slice(0, max);
    const docs = rows.map(({ id, data }) => {
      const picked = fields
        ? Object.fromEntries(fields.filter((f) => f in data).map((f) => [f, data[f]]))
        : data;
      return new DocumentSnapshot(new DocumentReference(this.store, this.name, id), picked);
    });
    return { docs, size: docs.length };
  }

  count(): { get: () => Promise<{ data: () => { count: number } }> } {
    return {
      get: async () => {
        const { size } = await this.get();
        return { data: () => ({ count: size }) };
      },
    };
  }
}

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function newId(): string {
  let id = '';
  while (id.length < 20) {
    for (const byte of randomBytes(20)) {
      if (byte < 248 && id.length < 20) id += ID_ALPHABET[byte % 62];
    }
  }
  return id;
}

export class CollectionReference extends Query {
  doc(id: string = newId()): DocumentReference {
    return new DocumentReference(this.store, this.name, id);
  }
  async add(data: object): Promise<DocumentReference> {
    const ref = this.doc();
    await this.store.exclusive(() => ref.applyCreate(data));
    return ref;
  }
}

/** Writes are collected and applied in one SQLite transaction when `fn` is done. */
export class Transaction {
  readonly writes: Write[] = [];
  get(ref: DocumentReference): Promise<DocumentSnapshot> {
    return ref.get();
  }
  set(ref: DocumentReference, data: object, options: { merge?: boolean } = {}): void {
    this.writes.push(() => ref.applySet(data, options));
  }
  create(ref: DocumentReference, data: object): void {
    this.writes.push(() => ref.applyCreate(data));
  }
  update(ref: DocumentReference, data: object): void {
    this.writes.push(() => ref.applyUpdate(data));
  }
}

export class Store {
  readonly sql: DatabaseSync;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.sql = new DatabaseSync(join(dataDir, 'steinabi.db'));
    this.sql.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS documents (
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (collection, id)
      ) WITHOUT ROWID;
    `);
  }

  collection(name: string): CollectionReference {
    return new CollectionReference(this, name);
  }

  read(collection: string, id: string): Fields | undefined {
    const row = this.sql
      .prepare('SELECT data FROM documents WHERE collection = ? AND id = ?')
      .get(collection, id);
    return row ? (decode(JSON.parse(String(row['data']))) as Fields) : undefined;
  }

  readAll(collection: string): { id: string; data: Fields }[] {
    return this.sql
      .prepare('SELECT id, data FROM documents WHERE collection = ? ORDER BY id')
      .all(collection)
      .map((row) => ({
        id: String(row['id']),
        data: decode(JSON.parse(String(row['data']))) as Fields,
      }));
  }

  write(collection: string, id: string, data: Fields): void {
    this.sql
      .prepare('INSERT OR REPLACE INTO documents (collection, id, data) VALUES (?, ?, ?)')
      .run(collection, id, JSON.stringify(encode(data)));
  }

  remove(collection: string, id: string): void {
    this.sql.prepare('DELETE FROM documents WHERE collection = ? AND id = ?').run(collection, id);
  }

  /** Runs after everything queued before it. Do not call from inside itself. */
  exclusive<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  runTransaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const tx = new Transaction();
      const result = await fn(tx);
      this.atomic(() => tx.writes.forEach((write) => write()));
      return result;
    });
  }

  atomic(work: () => void): void {
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      work();
      this.sql.exec('COMMIT');
    } catch (error) {
      this.sql.exec('ROLLBACK');
      throw error;
    }
  }

  /** Counters of windows that are over. Firestore did this with a TTL policy. */
  async deleteExpired(collection: string, field = 'expiresAt'): Promise<number> {
    return this.exclusive(() => {
      const now = Timestamp.now();
      const old = this.readAll(collection).filter(
        ({ data }) => data[field] instanceof Timestamp && compare(data[field], now) < 0,
      );
      this.atomic(() => old.forEach(({ id }) => this.remove(collection, id)));
      return old.length;
    });
  }
}

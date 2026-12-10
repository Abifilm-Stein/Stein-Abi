import { Firestore, type Transaction } from '@google-cloud/firestore';
import { env } from './env.js';

/**
 * Firestore data model.
 *
 * Moving off Postgres cost us three guarantees the database used to enforce
 * on its own: row level security, a trigger blocking "verwendet" while a
 * withdrawal is open, and a partial unique index allowing one open request
 * per submission. Firestore has none of those, so:
 *
 *  - access control lives in this API only, and firestore.rules denies all
 *    client access so there is exactly one implementation to audit
 *  - the two multi-document invariants are enforced inside transactions
 *    (see `submissions.openWithdrawal`)
 *
 * That is weaker than a trigger -- a bug here is no longer caught by the
 * database -- which is why both invariants are covered by tests.
 */

export const db = new Firestore({
  ...(env.projectId ? { projectId: env.projectId } : {}),
  databaseId: env.firestoreDatabase,
  ignoreUndefinedProperties: true,
});

export const collections = {
  /** One document per person. Carries the login code hash alongside the
   * profile fields, so there is one user collection rather than two. */
  users: db.collection('users'),
  /** One document per uploaded file. */
  media: db.collection('media'),
  withdrawals: db.collection('withdrawalRequests'),
  rateLimits: db.collection('rateLimits'),
} as const;

export interface UserDoc {
  username: string;
  email: string;
  /** Team user and time when the team typed in the address (not set for addresses imported from a list). */
  emailSetBy?: string;
  emailSetAt?: string;
  profileImageUrl: string;
  createdAt: FirebaseFirestore.Timestamp | string;

  /* Login by personal code. */
  schoolClass: string;
  /** scrypt hash of the canonical code. The code itself is never stored. */
  codeHash: string;
  /** First four characters, so the team can tell two printed slips apart. */
  codeHint: string;
  revoked: boolean;
  lastSeenAt?: string;
  /** ISO time until which the per-account upload limits are lifted. Set by the team. */
  unlimitedUntil?: string;
  /** Number on the class attendance list. Printed on the number plate in the portrait photo. */
  listNumber?: number;
}

export type WithdrawalStatus = 'offen' | 'erledigt' | 'zurueckgenommen';

export interface WithdrawalDoc {
  mediaId: string;
  userId: string;
  uploaderName: string;
  uploaderClass: string;
  assetCount: number;
  reason: string;
  status: WithdrawalStatus;
  createdAt: string;
  resolvedAt?: string;
  resolutionNote?: string;
}

export const nowIso = (): string => new Date().toISOString();

/**
 * Fixed-window counter, incremented inside a transaction.
 *
 * A fixed window lets a caller burst across a boundary (up to 2x the limit in
 * theory). A sliding window would need a document per attempt, which costs
 * far more writes than this protection is worth here.
 *
 * @returns whether the request fits inside the limit
 */
export async function consumeQuota(
  tx: Transaction,
  key: string,
  limit: number,
  amount = 1,
): Promise<boolean> {
  const bucket = Math.floor(Date.now() / 3_600_000);
  const ref = collections.rateLimits.doc(`${key}_${bucket}`);
  const snapshot = await tx.get(ref);
  const used: number = snapshot.exists ? (snapshot.get('used') as number) ?? 0 : 0;

  if (used + amount > limit) return false;

  tx.set(
    ref,
    {
      used: used + amount,
      // A Firestore TTL policy on this field cleans the documents up; without
      // one the collection grows without bound.
      expiresAt: new Date((bucket + 2) * 3_600_000),
    },
    { merge: true },
  );
  return true;
}

/**
 * Consume several quotas atomically. Firestore transactions require every
 * read to precede every write, so all counters are read first and written
 * only if none of them is exhausted.
 */
export async function consumeQuotas(
  tx: Transaction,
  quotas: { key: string; limit: number; amount?: number; windowHours?: number }[],
): Promise<boolean> {
  const now = Date.now();
  const bucketOf = (q: { windowHours?: number }) => Math.floor(now / ((q.windowHours ?? 1) * 3_600_000));
  const refs = quotas.map((q) => collections.rateLimits.doc(`${q.key}_${bucketOf(q)}`));
  const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));

  const used = snapshots.map((s) => (s.exists ? ((s.get('used') as number) ?? 0) : 0));
  const exceeded = quotas.some((q, i) => used[i]! + (q.amount ?? 1) > q.limit);
  if (exceeded) return false;

  quotas.forEach((q, i) => {
    tx.set(
      refs[i]!,
      {
        used: used[i]! + (q.amount ?? 1),
        expiresAt: new Date((bucketOf(q) + 2) * (q.windowHours ?? 1) * 3_600_000),
      },
      { merge: true },
    );
  });
  return true;
}

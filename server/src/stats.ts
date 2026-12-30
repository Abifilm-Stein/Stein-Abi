import { readFileSync, statSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { UserDoc, WithdrawalDoc } from './db.js';
import { env } from './env.js';
import { EMAIL_PATTERN } from './mail.js';
import { MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, type MediaDoc } from './media.js';
import type { Store } from './store.js';

/**
 * Numbers for the operator's private dashboard (GET /internal/stats).
 * Totals only: no names, addresses, titles, file names or reasons, because the
 * people behind them are students and the dashboard does not need them.
 */

const DAY = 86_400_000;

function tally(values: (string | undefined)[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const value of values) {
    const key = value || '(leer)';
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}
const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
const iso = (value: unknown): string => (typeof value === 'string' ? value : ((value as { toJSON?: () => string })?.toJSON?.() ?? ''));
const berlinDay = (time: number): string => new Date(time).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

function backupStatus(): unknown {
  try {
    return JSON.parse(readFileSync(env.backupStatusFile, 'utf8'));
  } catch {
    return null;
  }
}

export async function buildStats(db: Store, consentVersion: string): Promise<object> {
  const now = Date.now();
  const rows = async <T>(name: string): Promise<(T & { id: string })[]> =>
    (await db.collection(name).get()).docs.map((doc) => ({ ...(doc.data() as T), id: doc.id }));
  const [users, media, withdrawals] = await Promise.all([
    rows<UserDoc>('users'),
    rows<MediaDoc>('media'),
    rows<WithdrawalDoc>('withdrawalRequests'),
  ]);

  const created = media.map((m) => Date.parse(iso(m.createdAt))).filter(Number.isFinite);
  const since = (ms: number) => created.filter((t) => now - t < ms).length;
  const today = berlinDay(now);
  const perDay = new Map<string, { photos: number; videos: number; bytes: number }>();
  for (const m of media) {
    const time = Date.parse(iso(m.createdAt));
    if (!Number.isFinite(time)) continue;
    const day = perDay.get(berlinDay(time)) ?? { photos: 0, videos: 0, bytes: 0 };
    if (m.type === 'video') day.videos++;
    else day.photos++;
    day.bytes += m.fileSize ?? 0;
    perDay.set(berlinDay(time), day);
  }

  const seen = users.map((u) => Date.parse(u.lastSeenAt ?? '')).filter(Number.isFinite);
  const uploaders = new Set(media.map((m) => m.userId));
  const students = users.filter((u) => u.schoolClass !== 'Team');
  const open = withdrawals.filter((w) => w.status === 'offen').map((w) => w.createdAt).sort();

  const stored = db.sql.prepare('SELECT name, size FROM files').all() as { name: string; size: number }[];
  const storedNames = new Set(stored.map((f) => f.name));
  const wanted = new Set(media.map((m) => m.storageUrl.replace(`gs://${env.bucket}/`, '')));
  const uploads = db.sql
    .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS size, COALESCE(SUM(received), 0) AS received FROM uploads')
    .get() as { n: number; size: number; received: number };
  const disk = await statfs(env.dataDir);
  const size = (name: string): number => {
    try {
      return statSync(join(env.dataDir, name)).size;
    } catch {
      return 0;
    }
  };
  const bytesOf = (type: string) => sum(media.filter((m) => m.type === type).map((m) => m.fileSize ?? 0));

  return {
    time: new Date(now).toISOString(),
    media: {
      total: media.length,
      photos: media.filter((m) => m.type !== 'video').length,
      videos: media.filter((m) => m.type === 'video').length,
      bytes: sum(media.map((m) => m.fileSize ?? 0)),
      photoBytes: bytesOf('image'),
      videoBytes: bytesOf('video'),
      largestBytes: Math.max(0, ...media.map((m) => m.fileSize ?? 0)),
      today: created.filter((t) => berlinDay(t) === today).length,
      last24h: since(DAY),
      last7d: since(7 * DAY),
      firstAt: created.length ? new Date(Math.min(...created)).toISOString() : null,
      lastAt: created.length ? new Date(Math.max(...created)).toISOString() : null,
      byCategory: tally(media.map((m) => m.category)),
      byReview: tally(media.map((m) => m.reviewStatus)),
      byConsentVersion: tally(media.map((m) => m.consentVersion)),
      portraits: {
        confirmed: media.filter((m) => m.subjectStatus === 'bestaetigt').length,
        proposed: media.filter((m) => m.subjectStatus === 'vorgeschlagen').length,
        people: new Set(media.filter((m) => m.subjectStatus === 'bestaetigt').map((m) => m.subjectAccountId)).size,
      },
      perDay: [...perDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...v })),
    },
    accounts: {
      total: users.length,
      byClass: tally(users.map((u) => u.schoolClass)),
      students: students.length,
      studentsSignedIn: students.filter((u) => u.lastSeenAt).length,
      studentsUploaded: students.filter((u) => uploaders.has(u.id)).length,
      active24h: seen.filter((t) => now - t < DAY).length,
      active7d: seen.filter((t) => now - t < 7 * DAY).length,
      lastSeenAt: seen.length ? new Date(Math.max(...seen)).toISOString() : null,
      revoked: users.filter((u) => u.revoked === true).length,
      withEmail: users.filter((u) => EMAIL_PATTERN.test(u.email?.trim() ?? '')).length,
      unlimitedNow: users.filter((u) => Date.parse(u.unlimitedUntil ?? '') > now).length,
      teamLogins: Object.keys(env.teamUsers).length,
    },
    withdrawals: { total: withdrawals.length, byStatus: tally(withdrawals.map((w) => w.status)), oldestOpenAt: open[0] ?? null },
    storage: {
      files: stored.length,
      fileBytes: sum(stored.map((f) => f.size)),
      recordsWithoutFile: [...wanted].filter((name) => !storedNames.has(name)).length,
      filesWithoutRecord: stored.filter((f) => !wanted.has(f.name)).length,
      databaseBytes: size('steinabi.db') + size('steinabi.db-wal'),
      runningUploads: uploads.n,
      runningBytes: uploads.size,
      runningReceived: uploads.received,
      diskTotal: disk.blocks * disk.bsize,
      diskFree: disk.bavail * disk.bsize,
      minFreeBytes: env.minFreeBytes,
    },
    backup: backupStatus(),
    limits: {
      maxImageBytes: MAX_IMAGE_BYTES,
      maxVideoBytes: MAX_VIDEO_BYTES,
      accountFilesPerDay: env.accountFilesPerDay,
      accountBytesPerDay: env.accountBytesPerDay,
      accountDownloadsPerDay: env.accountDownloadsPerDay,
      uploadsPerHour: env.uploadsPerHour,
      uploadBytesPerHour: env.uploadBytesPerHour,
      loginAttemptsPerHour: env.loginAttemptsPerHour,
      teamLoginAttemptsPerHour: env.teamLoginAttemptsPerHour,
      codeMailsPerHour: env.codeMailsPerHour,
      sessionTtlHours: env.sessionTtlHours,
      rememberTtlHours: env.rememberTtlHours,
    },
    service: {
      uptimeSec: Math.round(process.uptime()),
      memoryBytes: process.memoryUsage().rss,
      node: process.version,
      mailConfigured: env.brevoApiKey !== '',
      consentVersion,
      publicUrl: env.publicUrl,
      allowedOrigins: env.allowedOrigins,
    },
  };
}

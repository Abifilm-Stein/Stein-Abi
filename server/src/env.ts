/**
 * Configuration from the environment.
 *
 * Read once at startup and validated eagerly: a missing secret should stop
 * the container from starting, not surface as a 500 on somebody's first
 * upload attempt.
 */

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Environment variable ${name} is required`);
  return value;
}

function optionalInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer`);
  }
  return parsed;
}

function parseTeamUsers(raw: string | undefined): Record<string, string> {
  if (!raw?.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) throw new Error('TEAM_USERS must be a JSON object');
  return Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>).map(([name, hash]) => [
      name.trim().toLowerCase(),
      String(hash),
    ]),
  );
}

export const env = {
  /** Holds the database and the uploaded files. Must not be served by the web server. */
  dataDir: required('DATA_DIR'),

  /** Address under which browsers reach this API. Upload and file links start with it. */
  publicUrl: required('PUBLIC_URL').replace(/\/$/, ''),

  /** Prefix in `storageUrl` (gs://<bucket>/media/...), kept from the Google days. */
  bucket: required('STORAGE_BUCKET'),

  /** Uploads are refused when less than this would stay free on the disk. */
  minFreeBytes: Number(process.env['MIN_FREE_BYTES']?.trim() || String(8 * 1024 * 1024 * 1024)),

  /** Signs session tokens. At least 32 bytes of randomness. */
  sessionSecret: required('SESSION_SECRET'),

  /** Salts the code and IP hashes. Changing it invalidates both. */
  hashSalt: required('HASH_SALT'),

  /** Brevo API key for the code mails. Optional: without it the admin page just shows the new code. */
  brevoApiKey: process.env['BREVO_API_KEY']?.trim() ?? '',

  /** How many code mails one account can get per hour (so the button cannot be used to spam a person). */
  codeMailsPerHour: optionalInt('CODE_MAILS_PER_HOUR', 3),

  /** How long a student session lasts. */
  sessionTtlHours: optionalInt('SESSION_TTL_HOURS', 12),

  /** How long a session lasts when the person ticked "Angemeldet bleiben" (default 7 days). */
  rememberTtlHours: optionalInt('REMEMBER_TTL_HOURS', 7 * 24),

  /** Student login attempts per IP per hour. A school shares one IP, and the
   * 12-character codes are far too strong to brute force at this rate. */
  loginAttemptsPerHour: optionalInt('LOGIN_ATTEMPTS_PER_HOUR', 300),

  /** Team login attempts per IP per hour. Kept strict: few people, one password each. */
  teamLoginAttemptsPerHour: optionalInt('TEAM_LOGIN_ATTEMPTS_PER_HOUR', 10),

  /** Upload sessions per IP per hour (a whole school may share one IP). */
  uploadsPerHour: optionalInt('UPLOADS_PER_HOUR', 400),

  /** Total bytes per IP per hour. */
  uploadBytesPerHour: Number(
    process.env['UPLOAD_BYTES_PER_HOUR']?.trim() || String(80 * 1024 * 1024 * 1024),
  ),

  /** Per account and day: files and bytes. Bounds what one stolen or abused code can store. */
  accountFilesPerDay: optionalInt('ACCOUNT_FILES_PER_DAY', 50),
  accountBytesPerDay: Number(
    process.env['ACCOUNT_BYTES_PER_DAY']?.trim() || String(12 * 1024 * 1024 * 1024),
  ),

  /** Student download-link requests per account and day. Bounds egress cost. */
  accountDownloadsPerDay: optionalInt('ACCOUNT_DOWNLOADS_PER_DAY', 40),

  /** Shared secret for the scheduled cleanup call. Empty disables the endpoint. */
  cleanupToken: process.env['CLEANUP_TOKEN']?.trim() ?? '',

  /** Shared secret of the operator's dashboard for GET /internal/stats. Empty disables it. */
  statsToken: process.env['STATS_TOKEN']?.trim() ?? '',

  /** Written by the nightly backup (deploy/steinabi-backup), only read here. */
  backupStatusFile: process.env['BACKUP_STATUS_FILE']?.trim() || '/var/lib/steinabi-backup/status.json',

  /** Origins allowed to call the API and upload. */
  allowedOrigins: (process.env['ALLOWED_ORIGINS'] ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),

  /** Film team: JSON object `{ "username": "<scrypt hash>" }`. */
  teamUsers: parseTeamUsers(process.env['TEAM_USERS']),

  /** Only the reverse proxy on the same machine talks to this port. */
  host: process.env['HOST']?.trim() || '127.0.0.1',
  port: optionalInt('PORT', 8080),
} as const;

if (env.sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must be at least 32 characters');
}
if (!Number.isFinite(env.minFreeBytes) || env.minFreeBytes < 0) {
  throw new Error('MIN_FREE_BYTES must be a number');
}
if (env.allowedOrigins.length === 0) {
  throw new Error('ALLOWED_ORIGINS must list at least one origin');
}

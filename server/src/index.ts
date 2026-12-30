import { timingSafeEqual } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { collections, consumeQuotas, db, nowIso, type UserDoc, type WithdrawalDoc } from './db.js';
import { env } from './env.js';
import {
  confirmUpload,
  createUploadSession,
  deleteMedia,
  deleteOrphanedObjects,
  files,
  listMediaByUser,
  MAX_VIDEO_BYTES,
  MediaError,
  signedUrlFor,
  type MediaDoc,
} from './media.js';
import { MAX_CHUNK_BYTES } from './files.js';
import { codeMail, EMAIL_PATTERN, maskEmail, sendMail } from './mail.js';
import { buildStats } from './stats.js';
import { formatCode, generateCode, hashCode, hashIp, issueToken, readTeamToken, readToken, signIn, signInTeam, type Session } from './session.js';

/** Keep in sync with CONSENT_VERSION in src/app/core/config.ts. */
const CONSENT_VERSION = '2026-12-30-1';

type Vars = { session: Session; team: string };
const app = new Hono<{ Variables: Vars }>();

app.use(
  '*',
  cors({
    origin: env.allowedOrigins,
    // PUT is needed by PUT /admin/media/:id/subject; without it the browser blocks the preflight.
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'Content-Range'],
    // Tells the browser how much of an upload has arrived.
    exposeHeaders: ['Range'],
    maxAge: 3600,
  }),
);

/** The website asks this first and stays closed without an answer, so it must
 * prove that the database works, not only that the process runs. */
app.get('/healthz', (c) => {
  db.sql.prepare('SELECT 1 FROM documents LIMIT 1').get();
  return c.text('ok');
});

/* -------------------------------------------------------------------------
 * Access
 * ---------------------------------------------------------------------- */

function callerIp(c: { req: { header: (name: string) => string | undefined } }): string {
  // nginx sets the header to the address of the connection. Only the last entry
  // counts; earlier ones are client-supplied and must not be trusted.
  const forwarded = c.req.header('x-forwarded-for');
  if (!forwarded) return 'unknown';
  const parts = forwarded.split(',').map((part) => part.trim());
  return parts[parts.length - 1] || 'unknown';
}

/** Any signed-in student. */
const requireSession = createMiddleware<{ Variables: Vars }>(async (c, next) => {
  const header = c.req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const session = token ? await readToken(token) : null;
  if (!session) return c.json({ error: 'Nicht angemeldet.' }, 401);
  c.set('session', session);
  await next();
});

/**
 * Film team.
 *
 * A separate token from the student session (own audience), issued by
 * POST /auth/sign-in to personal accounts with hashed passwords. The
 * earlier version trusted the IAP header, which anyone can forge on a
 * publicly reachable service.
 */
const requireTeam = createMiddleware<{ Variables: Vars }>(async (c, next) => {
  const header = c.req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const email = token ? await readTeamToken(token) : null;
  if (!email) return c.json({ error: 'Nur fuer das Abifilm-Team.' }, 403);
  c.set('team', email);
  await next();
});

/** Machine callers: a shared secret as bearer token. An empty secret refuses everybody. */
function hasSecret(c: { req: { header: (name: string) => string | undefined } }, secret: string): boolean {
  const expected = Buffer.from(secret);
  const given = Buffer.from((c.req.header('authorization') ?? '').replace(/^Bearer /, ''));
  return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
}

/** True while a team grant ("unlimitedUntil") is still running. */
function isUnlimitedNow(until: string | null | undefined): boolean {
  if (!until) return false;
  const time = Date.parse(until);
  return Number.isFinite(time) && time > Date.now();
}

/** How long a team grant lasts. */
const UNLIMITED_HOURS = 24;

function mediaErrorStatus(code: string): 400 | 403 | 404 | 507 {
  if (code === 'disk-full') return 507;
  if (code === 'forbidden') return 403;
  if (code === 'not-found') return 404;
  return 400;
}

/* -------------------------------------------------------------------------
 * Session
 * ---------------------------------------------------------------------- */

app.post('/auth/sign-in', async (c) => {
  const parsed = z
    .object({ username: z.string().min(1).max(100), password: z.string().min(1).max(200) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Angaben fehlen.' }, 400);

  const outcome = await signInTeam(parsed.data.username, parsed.data.password, callerIp(c));
  if (!outcome.ok) {
    if (outcome.reason === 'rate-limited') {
      return c.json({ error: 'Zu viele Versuche. Bitte warte eine Stunde.' }, 429);
    }
    return c.json({ error: 'Benutzername oder Passwort stimmen nicht.' }, 401);
  }
  return c.json({ token: outcome.token });
});

app.post('/session', async (c) => {
  const parsed = z
    .object({ code: z.string().min(1).max(64), remember: z.boolean().default(false) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Code fehlt.' }, 400);

  const outcome = await signIn(parsed.data.code, callerIp(c));

  if (!outcome.ok) {
    if (outcome.reason === 'rate-limited') {
      return c.json({ error: 'Zu viele Versuche. Bitte warte eine Stunde.' }, 429);
    }
    // Identical answer for unknown and revoked codes, so the response cannot
    // be used to probe which codes exist.
    return c.json({ error: 'Diesen Code kennen wir nicht.' }, 401);
  }

  return c.json({
    token: await issueToken(outcome.session, parsed.data.remember),
    account: {
      id: outcome.session.accountId,
      displayName: outcome.session.displayName,
      schoolClass: outcome.session.schoolClass,
    },
  });
});

/* -------------------------------------------------------------------------
 * Upload
 * ---------------------------------------------------------------------- */

app.post('/media/uploads', requireSession, async (c) => {
  const session = c.get('session');
  const parsed = z
    .object({
      filename: z.string().min(1).max(300),
      contentType: z.string().max(200).default(''),
      sizeBytes: z.number().int().positive().max(MAX_VIDEO_BYTES),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Ungueltige Angaben zur Datei.' }, 400);

  const ipKey = hashIp(callerIp(c));
  // Team grant: while it lasts, the per-account daily limits are skipped. The
  // per-IP hourly limits stay, so a grant cannot be used to flood the bucket.
  const account = await collections.users.doc(session.accountId).get();
  const unlimitedUntil = (account.data() as UserDoc | undefined)?.unlimitedUntil;
  const unlimited = isUnlimitedNow(unlimitedUntil);
  const allowed = await db.runTransaction(async (tx) => {
    return consumeQuotas(tx, [
      { key: `files_${ipKey}`, limit: env.uploadsPerHour },
      { key: `bytes_${ipKey}`, limit: env.uploadBytesPerHour, amount: parsed.data.sizeBytes },
      ...(unlimited
        ? []
        : [
            { key: `acct_files_${session.accountId}`, limit: env.accountFilesPerDay, windowHours: 24 },
            {
              key: `acct_bytes_${session.accountId}`,
              limit: env.accountBytesPerDay,
              amount: parsed.data.sizeBytes,
              windowHours: 24,
            },
          ]),
    ]);
  });
  if (!allowed) {
    return c.json({ error: 'Upload-Limit erreicht. Bitte spaeter weitermachen.' }, 429);
  }

  try {
    return c.json(await createUploadSession({ ...parsed.data, userId: session.accountId }));
  } catch (error) {
    if (error instanceof MediaError) {
      return c.json({ error: error.message }, mediaErrorStatus(error.code));
    }
    throw error;
  }
});

/**
 * The bytes of an upload, in chunks. No session token: the random id in the
 * address is the permission to write this one file, and only this one.
 */
app.put('/uploads/:id', async (c) => {
  if (Number(c.req.header('content-length') ?? 0) > MAX_CHUNK_BYTES) return c.body(null, 413);
  const body = new Uint8Array(await c.req.arrayBuffer());
  const result = await files.receive(c.req.param('id'), c.req.header('content-range') ?? '', body);
  // 308 without a Location is "resume incomplete", not a redirect.
  if (result.status === 308 && result.received > 0) c.header('Range', `bytes=0-${result.received - 1}`);
  return c.body(null, result.status);
});

/** One file, only with a valid signed link (see signedUrlFor). */
app.on(['GET', 'HEAD'], '/files/media/:file', async (c) => {
  const name = `media/${c.req.param('file')}`;
  if (!files.isValidLink(name, c.req.query('expires') ?? '', c.req.query('signature') ?? '')) {
    return c.text('Der Link ist abgelaufen.', 403);
  }
  return files.respond(name, c.req.header('range'), c.req.method === 'HEAD');
});

app.post('/media', requireSession, async (c) => {
  const session = c.get('session');
  const parsed = z
    .object({
      storagePath: z.string().min(1).max(300),
      title: z.string().max(200).default(''),
      description: z.string().max(2000).default(''),
      category: z.string().min(1).max(80),
      grade: z.enum(['5', '6', '7', '8', '9', '10', 'EF', 'Q1', 'Q2']),
      consentPersons: z.literal(true),
      consentPrivacy: z.literal(true),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Angaben unvollstaendig oder Einwilligung fehlt.' }, 400);
  }

  try {
    const { id, doc } = await confirmUpload({
      userId: session.accountId,
      uploaderName: session.displayName,
      uploaderClass: session.schoolClass,
      storagePath: parsed.data.storagePath,
      title: parsed.data.title,
      description: parsed.data.description,
      category: parsed.data.category,
      grade: parsed.data.grade,
      consentVersion: CONSENT_VERSION,
    });
    return c.json({ id, ...doc }, 201);
  } catch (error) {
    if (error instanceof MediaError) {
      return c.json({ error: error.message }, mediaErrorStatus(error.code));
    }
    throw error;
  }
});

/* -------------------------------------------------------------------------
 * Reading -- this is where "only your own" is enforced
 * ---------------------------------------------------------------------- */

app.get('/media/mine', requireSession, async (c) => {
  const session = c.get('session');
  return c.json(await listMediaByUser(session.accountId));
});

/**
 * Photos in which the signed-in person is shown, confirmed by the team.
 * Only ids, type and date: the document also holds the uploader's name and
 * consent record, which this person has no reason to see.
 */
app.get('/media/of-me', requireSession, async (c) => {
  const session = c.get('session');
  const snapshot = await collections.media
    .where('subjectAccountId', '==', session.accountId)
    .where('subjectStatus', '==', 'bestaetigt')
    .limit(200)
    .get();

  const items = snapshot.docs.map((doc) => {
    const data = doc.data() as MediaDoc;
    return { id: doc.id, type: data.type, createdAt: data.createdAt.toDate().toISOString() };
  });
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return c.json(items);
});

app.get('/media/count', async (c) => {
  const snapshot = await collections.media.count().get();
  return c.json({ count: snapshot.data().count });
});

/**
 * Time-limited URL for one file.
 *
 * The ownership check is the load-bearing line here: without it, knowing a
 * document id would be enough to view anybody's upload, and
 * document ids are not secrets.
 */
app.get('/media/:id/url', requireSession, async (c) => {
  const session = c.get('session');
  const snapshot = await collections.media.doc(c.req.param('id')).get();

  // Same answer for "does not exist" and "not yours", so the endpoint cannot
  // be used to discover which ids exist.
  if (!snapshot.exists) return c.json({ error: 'Nicht gefunden.' }, 404);
  const doc = snapshot.data() as MediaDoc;
  const isOwner = doc.userId === session.accountId;
  const isConfirmedSubject =
    doc.subjectAccountId === session.accountId && doc.subjectStatus === 'bestaetigt';
  if (!isOwner && !isConfirmedSubject) return c.json({ error: 'Nicht gefunden.' }, 404);

  // Each link can be replayed for its whole lifetime, so the number of links
  // per account is what bounds egress cost.
  const allowed = await db.runTransaction((tx) =>
    consumeQuotas(tx, [
      { key: `dl_${session.accountId}`, limit: env.accountDownloadsPerDay, windowHours: 24 },
    ]),
  );
  if (!allowed) return c.json({ error: 'Download-Limit fuer heute erreicht.' }, 429);

  const path = doc.storageUrl.replace(`gs://${env.bucket}/`, '');
  return c.json({ url: await signedUrlFor(path), expiresInMinutes: 15 });
});

app.delete('/media/:id', requireSession, async (c) => {
  const session = c.get('session');
  try {
    await deleteMedia(c.req.param('id'), session.accountId);
    return c.body(null, 204);
  } catch (error) {
    if (error instanceof MediaError) {
      return c.json({ error: error.message }, mediaErrorStatus(error.code));
    }
    throw error;
  }
});

/* -------------------------------------------------------------------------
 * Withdrawal requests
 * ---------------------------------------------------------------------- */

app.post('/media/:id/withdrawal', requireSession, async (c) => {
  const session = c.get('session');
  const parsed = z
    .object({ reason: z.string().trim().min(3).max(2000) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Bitte gib eine Begruendung an.' }, 400);

  const mediaRef = collections.media.doc(c.req.param('id'));
  const requestRef = collections.withdrawals.doc();

  try {
    await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(mediaRef);
      if (!snapshot.exists) throw new Error('not-found');

      const doc = snapshot.data() as MediaDoc;
      if (doc.userId !== session.accountId) throw new Error('not-found');
      // This read-then-write inside a transaction is what keeps it to one open
      // request per file.
      if (doc.openWithdrawal) throw new Error('already-open');

      const createdAt = nowIso();
      const request: WithdrawalDoc = {
        mediaId: mediaRef.id,
        userId: session.accountId,
        uploaderName: doc.uploaderName,
        uploaderClass: doc.uploaderClass,
        assetCount: 1,
        reason: parsed.data.reason,
        status: 'offen',
        createdAt,
      };

      tx.create(requestRef, request);
      tx.update(mediaRef, {
        openWithdrawal: { id: requestRef.id, reason: parsed.data.reason, createdAt },
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'already-open') {
      return c.json({ error: 'Fuer diese Datei laeuft bereits ein Antrag.' }, 409);
    }
    return c.json({ error: 'Nicht gefunden.' }, 404);
  }

  return c.json({ id: requestRef.id }, 201);
});

app.delete('/withdrawals/mine/:id', requireSession, async (c) => {
  const session = c.get('session');
  const requestRef = collections.withdrawals.doc(c.req.param('id'));

  try {
    await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(requestRef);
      if (!snapshot.exists) throw new Error('not-found');

      const request = snapshot.data() as WithdrawalDoc;
      if (request.userId !== session.accountId) throw new Error('not-found');
      if (request.status !== 'offen') throw new Error('not-open');

      tx.update(requestRef, { status: 'zurueckgenommen', resolvedAt: nowIso() });
      tx.update(collections.media.doc(request.mediaId), { openWithdrawal: null });
    });
  } catch {
    return c.json({ error: 'Antrag nicht gefunden.' }, 404);
  }

  return c.body(null, 204);
});

/* -------------------------------------------------------------------------
 * Team
 * ---------------------------------------------------------------------- */

app.get('/admin/media', requireTeam, async (c) => {
  const snapshot = await collections.media.orderBy('createdAt', 'desc').limit(1000).get();
  return c.json(snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() as MediaDoc) })));
});

/**
 * Account overview for the team: who exists, who has signed in, who uploaded
 * what. Never returns the code hash. One pass over users and media, fine at
 * year-group scale (hundreds of rows).
 */
app.get('/admin/accounts', requireTeam, async (c) => {
  const [users, media] = await Promise.all([
    collections.users.limit(2000).get(),
    collections.media.select('userId', 'type', 'fileSize', 'subjectAccountId', 'subjectStatus').limit(20000).get(),
  ]);

  const portraits = new Map<string, { confirmed: number; proposed: number }>();
  const totals = new Map<string, { photos: number; videos: number; bytes: number }>();
  for (const doc of media.docs) {
    const { userId, type, fileSize, subjectAccountId, subjectStatus } = doc.data() as Pick<
      MediaDoc,
      'userId' | 'type' | 'fileSize' | 'subjectAccountId' | 'subjectStatus'
    >;
    if (subjectAccountId && (subjectStatus === 'bestaetigt' || subjectStatus === 'vorgeschlagen')) {
      const count = portraits.get(subjectAccountId) ?? { confirmed: 0, proposed: 0 };
      if (subjectStatus === 'bestaetigt') count.confirmed++;
      else count.proposed++;
      portraits.set(subjectAccountId, count);
    }
    const sum = totals.get(userId) ?? { photos: 0, videos: 0, bytes: 0 };
    if (type === 'video') sum.videos++;
    else sum.photos++;
    sum.bytes += fileSize ?? 0;
    totals.set(userId, sum);
  }

  return c.json(
    users.docs
      .map((doc) => {
        const user = doc.data() as UserDoc;
        const created = user.createdAt;
        return {
          id: doc.id,
          name: user.username,
          schoolClass: user.schoolClass ?? '',
          revoked: user.revoked === true,
          createdAt: typeof created === 'string' ? created : created?.toDate().toISOString() ?? '',
          lastSeenAt: user.lastSeenAt ?? null,
          unlimitedUntil: isUnlimitedNow(user.unlimitedUntil) ? user.unlimitedUntil! : null,
          listNumber: user.listNumber ?? null,
          // Only the masked form leaves the server; the full address stays in the database.
          emailMasked: EMAIL_PATTERN.test(user.email?.trim() ?? '') ? maskEmail(user.email.trim()) : null,
          emailSetBy: user.emailSetBy ?? null,
          emailSetAt: user.emailSetAt ?? null,
          portraitConfirmed: portraits.get(doc.id)?.confirmed ?? 0,
          portraitProposed: portraits.get(doc.id)?.proposed ?? 0,
          ...(totals.get(doc.id) ?? { photos: 0, videos: 0, bytes: 0 }),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'de')),
  );
});

type CodeMailStatus = 'gesendet' | 'keine_adresse' | 'nicht_eingerichtet' | 'zu_oft' | 'fehlgeschlagen';

/**
 * Issue a new code for one account, for when a printed one is lost or does not
 * work. The code goes by e-mail to ONE address and nowhere else: the team never
 * sees it, it is not in the response, not in the log. Only its hash is stored.
 *
 * The team either uses the address stored on the account or types one in
 * (`{ email }`). A typed address is saved on the account together with who set
 * it and when, so a changed address can be traced later.
 *
 * Order matters. The mail goes out first and the code is stored only once Brevo
 * has accepted it. If anything fails before that, nothing changes and the old
 * code keeps working, so nobody is locked out by a failed mail.
 */
app.post('/admin/accounts/:id/reset-code', requireTeam, async (c) => {
  const body = z
    .object({ email: z.string().trim().max(200).optional() })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'Ungueltige Angaben.' }, 400);
  const typed = body.data.email?.toLowerCase() ?? '';
  if (typed && !EMAIL_PATTERN.test(typed)) return c.json({ error: 'Ungueltige E-Mail-Adresse.' }, 400);

  const ref = collections.users.doc(c.req.param('id'));
  const snapshot = await ref.get();
  if (!snapshot.exists) return c.json({ error: 'Nicht gefunden.' }, 404);
  const user = snapshot.data() as UserDoc;
  const notSent = (mail: CodeMailStatus) => c.json({ mail, mailTo: null as string | null });

  const stored = user.email?.trim().toLowerCase() ?? '';
  const address = typed || stored;
  if (!EMAIL_PATTERN.test(address)) return notSent('keine_adresse');
  if (!env.brevoApiKey) return notSent('nicht_eingerichtet');

  const allowed = await db.runTransaction((tx) =>
    consumeQuotas(tx, [{ key: `codemail_${snapshot.id}`, limit: env.codeMailsPerHour, windowHours: 1 }]),
  );
  if (!allowed) return notSent('zu_oft');

  const code = generateCode();
  try {
    await sendMail(env.brevoApiKey, { email: address, name: user.username }, codeMail(user.username, formatCode(code), true));
  } catch (error) {
    // Neither the code nor the address goes into the log.
    console.error('code mail failed:', error instanceof Error ? error.message : 'unknown');
    return c.json({ mail: 'fehlgeschlagen' as const, mailTo: maskEmail(address) });
  }

  await ref.update({
    codeHash: await hashCode(code),
    codeHint: code.slice(0, 4),
    revoked: false,
    ...(typed && typed !== stored
      ? { email: typed, emailSetBy: c.get('team'), emailSetAt: nowIso() }
      : {}),
  });
  return c.json({ mail: 'gesendet' as const, mailTo: maskEmail(address) });
});

/**
 * Lift the per-account upload limits for 24 hours, e.g. for someone who has to
 * hand in a large batch of photos. Per-IP limits stay in force. Calling it
 * again restarts the 24 hours.
 */
app.post('/admin/accounts/:id/unlimited', requireTeam, async (c) => {
  const ref = collections.users.doc(c.req.param('id'));
  const snapshot = await ref.get();
  if (!snapshot.exists) return c.json({ error: 'Nicht gefunden.' }, 404);

  const until = new Date(Date.now() + UNLIMITED_HOURS * 3_600_000).toISOString();
  await ref.update({ unlimitedUntil: until });
  return c.json({ unlimitedUntil: until });
});

/** End a grant early. */
app.delete('/admin/accounts/:id/unlimited', requireTeam, async (c) => {
  const ref = collections.users.doc(c.req.param('id'));
  const snapshot = await ref.get();
  if (!snapshot.exists) return c.json({ error: 'Nicht gefunden.' }, 404);

  await ref.update({ unlimitedUntil: null });
  return c.json({ unlimitedUntil: null });
});

/**
 * Say who is shown in a photo. The team gives either the number from the
 * attendance list or an account id, and either confirms it or only saves it
 * as a suggestion. `none` marks a photo that shows nobody who can be assigned,
 * `reject` says the current suggestion is wrong and must be looked at again.
 * Only a confirmed assignment is visible to the person.
 */
app.put('/admin/media/:id/subject', requireTeam, async (c) => {
  const parsed = z
    .union([
      z.object({ listNumber: z.number().int().min(1).max(9999), confirm: z.boolean() }),
      z.object({ accountId: z.string().min(1).max(200), confirm: z.boolean() }),
      z.object({ none: z.literal(true) }),
      z.object({ reject: z.literal(true) }),
    ])
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Ungueltige Angaben.' }, 400);

  const ref = collections.media.doc(c.req.param('id'));
  const snapshot = await ref.get();
  if (!snapshot.exists) return c.json({ error: 'Datei nicht gefunden.' }, 404);

  if ('reject' in parsed.data) {
    // The wrong number stays in subjectNumber so it is clear what was rejected;
    // the account link goes, so the photo counts for nobody.
    await ref.update({ subjectAccountId: null, subjectStatus: 'abgelehnt' });
    return c.json({
      subjectAccountId: null,
      subjectNumber: (snapshot.data() as MediaDoc).subjectNumber ?? null,
      subjectStatus: 'abgelehnt' as const,
    });
  }

  if ('none' in parsed.data) {
    await ref.update({ subjectAccountId: null, subjectNumber: null, subjectStatus: 'keine' });
    return c.json({ subjectAccountId: null, subjectNumber: null, subjectStatus: 'keine' });
  }

  let accountId: string;
  let listNumber: number | null;
  if ('listNumber' in parsed.data) {
    const match = await collections.users.where('listNumber', '==', parsed.data.listNumber).limit(2).get();
    if (match.size !== 1) {
      return c.json({ error: `Nummer ${parsed.data.listNumber} gehoert zu keinem Konto.` }, 404);
    }
    accountId = match.docs[0]!.id;
    listNumber = parsed.data.listNumber;
  } else {
    const account = await collections.users.doc(parsed.data.accountId).get();
    if (!account.exists) return c.json({ error: 'Konto nicht gefunden.' }, 404);
    accountId = account.id;
    listNumber = (account.data() as UserDoc).listNumber ?? null;
  }

  const result = {
    subjectAccountId: accountId,
    subjectNumber: listNumber,
    subjectStatus: parsed.data.confirm ? ('bestaetigt' as const) : ('vorgeschlagen' as const),
  };
  await ref.update(result);
  return c.json(result);
});

/** Same as the student endpoint, but without the ownership restriction. */
/**
 * Cleanup on demand; it also runs every hour by itself (see the end of this
 * file). Not session based: a shared secret in the
 * Authorization header, compared in constant time. Disabled until
 * CLEANUP_TOKEN is set.
 */
app.post('/internal/cleanup', async (c) => {
  if (!hasSecret(c, env.cleanupToken)) return c.json({ error: 'Nicht erlaubt.' }, 403);
  return c.json({ deleted: await cleanUp() });
});

/** Totals for the operator's dashboard, see stats.ts. Disabled until STATS_TOKEN is set. */
app.get('/internal/stats', async (c) => {
  if (!hasSecret(c, env.statsToken)) return c.json({ error: 'Nicht erlaubt.' }, 403);
  c.header('Cache-Control', 'no-store');
  return c.json(await buildStats(db, CONSENT_VERSION));
});

/**
 * The team may delete any file, e.g. a failed take or something that should
 * not be in the film. Object first, then the record (see deleteMedia). An open
 * withdrawal request for the file is closed as done, since the material is gone.
 */
app.delete('/admin/media/:id', requireTeam, async (c) => {
  const id = c.req.param('id');
  const snapshot = await collections.media.doc(id).get();
  if (!snapshot.exists) return c.json({ error: 'Nicht gefunden.' }, 404);

  const doc = snapshot.data() as MediaDoc;
  await deleteMedia(id, doc.userId);

  if (doc.openWithdrawal) {
    await collections.withdrawals
      .doc(doc.openWithdrawal.id)
      .update({ status: 'erledigt', resolutionNote: 'Vom Team geloescht.', resolvedAt: nowIso() })
      .catch(() => undefined);
  }
  return c.body(null, 204);
});

app.get('/admin/media/:id/url', requireTeam, async (c) => {
  const snapshot = await collections.media.doc(c.req.param('id')).get();
  if (!snapshot.exists) return c.json({ error: 'Nicht gefunden.' }, 404);

  const doc = snapshot.data() as MediaDoc;
  const path = doc.storageUrl.replace(`gs://${env.bucket}/`, '');
  return c.json({ url: await signedUrlFor(path, 60), expiresInMinutes: 60 });
});

app.patch('/admin/media/:id', requireTeam, async (c) => {
  const parsed = z
    .object({ reviewStatus: z.enum(['neu', 'gesichtet', 'verwendet', 'aussortiert']) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Ungueltiger Status.' }, 400);

  const ref = collections.media.doc(c.req.param('id'));

  try {
    await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists) throw new Error('not-found');

      const doc = snapshot.data() as MediaDoc;
      // Material with an open withdrawal request must not be marked as used.
      if (parsed.data.reviewStatus === 'verwendet' && doc.openWithdrawal) {
        throw new Error('withdrawal-open');
      }
      tx.update(ref, { reviewStatus: parsed.data.reviewStatus });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'withdrawal-open') {
      return c.json(
        { error: 'Datei hat einen offenen Rueckzugsantrag und darf nicht verwendet werden.' },
        409,
      );
    }
    return c.json({ error: 'Nicht gefunden.' }, 404);
  }

  return c.body(null, 204);
});

app.get('/admin/withdrawals', requireTeam, async (c) => {
  const snapshot = await collections.withdrawals.orderBy('createdAt', 'desc').get();
  const requests = snapshot.docs.map((doc) => ({
    id: doc.id,
    ...(doc.data() as WithdrawalDoc),
  }));

  requests.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'offen' ? -1 : 1;
    return b.createdAt.localeCompare(a.createdAt);
  });

  return c.json(requests);
});

app.patch('/admin/withdrawals/:id', requireTeam, async (c) => {
  const parsed = z
    .object({
      // No 'abgelehnt': withdrawing consent under Art. 7(3) GDPR cannot be
      // refused. This endpoint coordinates the removal, it does not decide it.
      status: z.enum(['erledigt', 'zurueckgenommen']),
      note: z.string().max(2000).default(''),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Ungueltiger Abschluss.' }, 400);

  const requestRef = collections.withdrawals.doc(c.req.param('id'));
  const snapshot = await requestRef.get();
  if (!snapshot.exists) return c.json({ error: 'Antrag nicht gefunden.' }, 404);

  const request = snapshot.data() as WithdrawalDoc;

  if (parsed.data.status === 'erledigt') {
    // Deletes the stored object as well, not just the record.
    await deleteMedia(request.mediaId, request.userId).catch(() => undefined);
  } else {
    await collections.media
      .doc(request.mediaId)
      .update({ openWithdrawal: null })
      .catch(() => undefined);
  }

  await requestRef.update({
    status: parsed.data.status,
    resolutionNote: parsed.data.note,
    resolvedAt: nowIso(),
  });

  return c.body(null, 204);
});

app.onError((error, c) => {
  console.error('unhandled', error);
  return c.json({ error: 'Unerwarteter Serverfehler.' }, 500);
});

/** Uploads nobody confirmed (24 hours, as promised in the privacy policy) and old counters. */
async function cleanUp(): Promise<number> {
  const deleted = await deleteOrphanedObjects(24);
  await files.deleteStaleUploads(24);
  await db.deleteExpired('rateLimits');
  return deleted;
}
setInterval(() => void cleanUp().catch((error) => console.error('cleanup failed', error)), 3_600_000).unref();

serve({ fetch: app.fetch, port: env.port, hostname: env.host }, (info) => {
  console.log(`steinabi-api listening on ${info.port}`);
});

export { app };

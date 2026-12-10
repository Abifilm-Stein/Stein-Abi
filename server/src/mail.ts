/**
 * Mail with the personal access code, sent through Brevo.
 *
 * Kept free of the server configuration (env.ts) on purpose: the one-off
 * script send-codes.ts uses it too, and must run without the server secrets.
 */

const SENDER = { name: 'Abifilm Stein', email: 'abifilm@steinabi.com' };
const SITE = 'https://steinabi.com';

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** "maria.muster@gmail.com" -> "m***@gmail.com". Only this form is ever shown to the team. */
export function maskEmail(address: string): string {
  const at = address.lastIndexOf('@');
  if (at < 1) return '***';
  return `${address[0]}***${address.slice(at)}`;
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface CodeMail {
  subject: string;
  html: string;
  text: string;
}

/**
 * @param reissued true when the person already had a code that is now void
 *                 (team clicked "Neuer Code"), false for the first mail.
 */
export function codeMail(name: string, code: string, reissued = false): CodeMail {
  const first = name.split(' ')[0] ?? name;
  const subject = reissued ? 'Dein neuer Zugangscode zum Abifilm-Upload' : 'Dein Zugang zum Abifilm-Upload';
  const intro = reissued
    ? 'das Abifilm-Team hat dir einen neuen Code ausgestellt. Dein bisheriger Code funktioniert nicht mehr.'
    : 'fuer den Abifilm koennen alle Fotos und Videos hochladen:';
  const introHtml = reissued
    ? 'das Abifilm-Team hat dir einen neuen Code ausgestellt. Dein bisheriger Code funktioniert nicht mehr.'
    : 'f&uuml;r den Abifilm k&ouml;nnen alle Fotos und Videos hochladen:';

  const text = [
    `Hallo ${first},`,
    '',
    intro,
    `${SITE}/anmelden`,
    '',
    `Dein persoenlicher Code: ${code}`,
    '',
    'Der Code gehoert nur dir. Bitte gib ihn nicht weiter.',
    'Unter "Meine Beitraege" siehst du spaeter alles, was du hochgeladen hast.',
    '',
    'Viele Gruesse',
    'Das Abifilm-Team',
  ].join('\n');

  const html = `<!doctype html><html lang="de"><body style="font-family:Arial,sans-serif;color:#1a1a1a;max-width:520px;margin:0 auto;padding:16px">
<p>Hallo ${escapeHtml(first)},</p>
<p>${introHtml}</p>
<p><a href="${SITE}/anmelden" style="display:inline-block;background:#1a1a1a;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Zum Upload</a></p>
<p>Dein pers&ouml;nlicher Code:</p>
<p style="font-size:24px;letter-spacing:2px;font-family:monospace;background:#f3f3f3;padding:12px;border-radius:6px;text-align:center">${escapeHtml(code)}</p>
<p>Der Code geh&ouml;rt nur dir. Bitte gib ihn nicht weiter. Unter &bdquo;Meine Beitr&auml;ge&ldquo; siehst du sp&auml;ter alles, was du hochgeladen hast.</p>
<p>Viele Gr&uuml;&szlig;e<br>Das Abifilm-Team</p></body></html>`;

  return { subject, html, text };
}

/** One transactional mail to exactly one recipient. Throws if Brevo refuses. */
export async function sendMail(apiKey: string, to: { email: string; name: string }, mail: CodeMail): Promise<void> {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: SENDER,
      replyTo: SENDER,
      to: [{ email: to.email, name: to.name }],
      subject: mail.subject,
      htmlContent: mail.html,
      textContent: mail.text,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  // The response text can echo the address, so it is not put into the error.
  if (!res.ok) throw new Error(`Brevo antwortet mit Status ${res.status}`);
}

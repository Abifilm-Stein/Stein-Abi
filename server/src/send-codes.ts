/**
 * Mail every student their personal code via Brevo.
 *
 * Input: CSV `Name;Stufe;Code;E-Mail` (provision.ts output plus an address column).
 * One-off bulk mailing from a file. Later single codes go out from the admin page
 * (POST /admin/accounts/:id/reset-code), to the address stored on that account.
 *
 *   npx tsx src/send-codes.ts codes-mail.csv                 # check only, sends nothing
 *   npx tsx src/send-codes.ts codes-mail.csv --test me@x.de  # first row to one address
 *   npx tsx src/send-codes.ts codes-mail.csv --send          # real send
 *
 * Needs BREVO_API_KEY in the environment.
 */
import { readFileSync } from 'node:fs';
import { codeMail, EMAIL_PATTERN, sendMail } from './mail.js';

const CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

interface Row {
  name: string;
  schoolClass: string;
  code: string;
  email: string;
}

function parse(path: string): { rows: Row[]; problems: string[] } {
  const rows: Row[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();

  readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .slice(1)
    .forEach((line, index) => {
      if (!line.trim()) return;
      const [name = '', schoolClass = '', code = '', email = ''] = line.split(';').map((p) => p.trim());
      const at = `Zeile ${index + 2} (${name || '?'})`;
      const email_ = email.toLowerCase();

      if (!name) problems.push(`${at}: Name fehlt`);
      if (!CODE.test(code)) problems.push(`${at}: Code ungueltig`);
      if (!EMAIL_PATTERN.test(email_)) problems.push(`${at}: Adresse ungueltig "${email}"`);
      else if (seen.has(email_)) problems.push(`${at}: Adresse doppelt "${email}"`);
      seen.add(email_);

      rows.push({ name, schoolClass, code, email: email_ });
    });

  return { rows, problems };
}

async function send(row: Row, to: string, apiKey: string): Promise<void> {
  await sendMail(apiKey, { email: to, name: row.name }, codeMail(row.name, row.code));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const testAt = args.indexOf('--test');
  const path = args.find((a, i) => !a.startsWith('--') && (testAt < 0 || i !== testAt + 1));
  if (!path) throw new Error('Aufruf: send-codes.ts <datei.csv> [--test adresse | --send]');

  const { rows, problems } = parse(path);
  console.log(`${rows.length} Zeilen, ${problems.length} Probleme.`);
  problems.forEach((p) => console.log(`  ! ${p}`));

  const testIndex = args.indexOf('--test');
  const real = args.includes('--send');
  if (!real && testIndex < 0) return console.log('Nur geprueft, nichts gesendet.');
  if (problems.length) throw new Error('Erst die Probleme beheben.');

  const apiKey = process.env['BREVO_API_KEY'];
  if (!apiKey) throw new Error('BREVO_API_KEY fehlt.');

  if (testIndex >= 0) {
    await send(rows[0]!, args[testIndex + 1]!, apiKey);
    return console.log(`Testmail an ${args[testIndex + 1]} gesendet.`);
  }

  let sent = 0;
  for (const row of rows) {
    try {
      await send(row, row.email, apiKey);
      sent++;
    } catch (error) {
      console.error(`FEHLER ${row.name}: ${(error as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  console.log(`${sent} von ${rows.length} gesendet.`);
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { codeMail, EMAIL_PATTERN, maskEmail, sendMail } from './mail.js';

describe('maskEmail', () => {
  it('shows only the first letter and the domain', () => {
    expect(maskEmail('maria.muster@gmail.com')).toBe('m***@gmail.com');
    expect(maskEmail('a@b.de')).toBe('a***@b.de');
  });
  it('never returns the input for something that is not an address', () => {
    expect(maskEmail('keine-adresse')).toBe('***');
    expect(maskEmail('')).toBe('***');
  });
});

describe('EMAIL_PATTERN', () => {
  it('accepts normal addresses and rejects junk', () => {
    expect(EMAIL_PATTERN.test('a.b@schule.de')).toBe(true);
    expect(EMAIL_PATTERN.test('a b@schule.de')).toBe(false);
    expect(EMAIL_PATTERN.test('a@schule')).toBe(false);
    expect(EMAIL_PATTERN.test('')).toBe(false);
  });
});

describe('codeMail', () => {
  it('greets with the first name and contains the code', () => {
    const mail = codeMail('Julian Tim Malik', 'ABCD-EFGH-JKLM');
    expect(mail.text).toContain('Hallo Julian,');
    expect(mail.text).toContain('ABCD-EFGH-JKLM');
    expect(mail.html).toContain('ABCD-EFGH-JKLM');
    expect(mail.subject).toBe('Dein Zugang zum Abifilm-Upload');
  });
  it('says the old code is void when a new one is issued', () => {
    const mail = codeMail('Anna Beispiel', 'ABCD-EFGH-JKLM', true);
    expect(mail.subject).toContain('neuer');
    expect(mail.text).toContain('bisheriger Code funktioniert nicht mehr');
    expect(mail.html).toContain('bisheriger Code funktioniert nicht mehr');
  });
  it('escapes the name in the HTML part', () => {
    expect(codeMail('<b>x</b> y', 'ABCD-EFGH-JKLM').html).not.toContain('<b>x');
  });
});

describe('sendMail', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends one mail to exactly one recipient with the api key header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);

    await sendMail('KEY123', { email: 'a@b.de', name: 'Anna' }, codeMail('Anna', 'ABCD-EFGH-JKLM', true));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(init.headers['api-key']).toBe('KEY123');
    const body = JSON.parse(init.body as string);
    expect(body.to).toEqual([{ email: 'a@b.de', name: 'Anna' }]);
    expect(body.cc).toBeUndefined();
    expect(body.bcc).toBeUndefined();
    expect(body.sender.email).toBe('abifilm@steinabi.com');
  });

  it('throws without echoing the response text, which can contain the address', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('bad address a@b.de', { status: 400 })));
    const error = await sendMail('K', { email: 'a@b.de', name: 'A' }, codeMail('A', 'ABCD-EFGH-JKLM')).catch(
      (e: Error) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('400');
    expect((error as Error).message).not.toContain('a@b.de');
  });
});

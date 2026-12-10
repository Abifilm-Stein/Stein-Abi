import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { MediaGateway } from '../../core/media/media-gateway';
import { AccountSummary, CodeReset } from '../../core/models';
import { Accounts } from './accounts';

const account = (id: string, name: string, emailMasked: string | null): AccountSummary => ({
  id, name, schoolClass: 'Q2', revoked: false, createdAt: '', lastSeenAt: null,
  unlimitedUntil: null, listNumber: 1, emailMasked, emailSetBy: null, emailSetAt: null,
  portraitConfirmed: 0, portraitProposed: 0, photos: 0, videos: 0, bytes: 0,
});

const CODE_SHAPE = /[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/;

describe('Accounts page: new code by e-mail', () => {
  const resetCode = vi.fn();
  let fixture: ReturnType<typeof TestBed.createComponent<Accounts>>;
  let confirmSpy: ReturnType<typeof vi.spyOn>;
  const root = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };

  const open = async (name: string) => {
    const row = Array.from(root().querySelectorAll('tbody tr')).find((r) => r.textContent?.includes(name))!;
    (Array.from(row.querySelectorAll('button')).find((b) => b.textContent?.includes('Neuer Code')) as HTMLButtonElement).click();
    await settle();
  };
  const type = async (value: string) => {
    const input = root().querySelector('#acc-mail') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const submit = () => root().querySelector('[data-testid="send-form"] button[type="submit"]') as HTMLButtonElement;
  const clickSend = async () => {
    submit().click();
    await settle();
  };

  beforeEach(async () => {
    resetCode.mockReset();
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await TestBed.configureTestingModule({
      imports: [Accounts],
      providers: [
        provideRouter([]),
        {
          provide: MediaGateway,
          useValue: {
            listAccounts: async () => [
              account('a1', 'Anna Mit Adresse', 'a***@gmail.com'),
              account('a2', 'Ben Ohne Adresse', null),
            ],
            resetCode,
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Accounts);
    await settle();
  });

  afterEach(() => confirmSpy.mockRestore());

  it('shows the masked address (or that none is stored) in the list', () => {
    expect(root().textContent).toContain('✉ a***@gmail.com');
    expect(root().textContent).toContain('keine E-Mail gespeichert');
  });

  it('opens a form on "Neuer Code" and sends nothing yet', async () => {
    await open('Ben Ohne Adresse');
    expect(root().querySelector('[data-testid="send-form"]')).not.toBeNull();
    expect(root().textContent).toContain('noch keine Adresse gespeichert');
    expect(resetCode).not.toHaveBeenCalled();
  });

  it('needs an address for an account that has none, and rejects a broken one', async () => {
    await open('Ben Ohne Adresse');
    expect(submit().disabled).toBe(true);
    await type('kein-at-zeichen');
    expect(submit().disabled).toBe(true);
    await type('ben@schule.de');
    expect(submit().disabled).toBe(false);
  });

  it('mails to the typed address, never shows a code and reloads the list', async () => {
    resetCode.mockResolvedValue({ mail: 'gesendet', mailTo: 'b***@schule.de' } satisfies CodeReset);
    await open('Ben Ohne Adresse');
    await type('  Ben@Schule.de ');
    await clickSend();
    expect(confirmSpy.mock.calls[0]![0]).toContain('an ben@schule.de schicken');
    expect(confirmSpy.mock.calls[0]![0]).toContain('Du siehst den Code nicht');
    expect(resetCode).toHaveBeenCalledWith('a2', 'ben@schule.de');
    expect(root().querySelector('[data-testid="mail-note"]')!.textContent).toContain('an b***@schule.de gesendet');
    expect(root().querySelector('[data-testid="send-form"]')).toBeNull();
    expect(root().textContent).not.toMatch(CODE_SHAPE);
  });

  it('uses the stored address when the field stays empty', async () => {
    resetCode.mockResolvedValue({ mail: 'gesendet', mailTo: 'a***@gmail.com' } satisfies CodeReset);
    await open('Anna Mit Adresse');
    expect(submit().disabled).toBe(false);
    await clickSend();
    expect(confirmSpy.mock.calls[0]![0]).toContain('der gespeicherten Adresse a***@gmail.com');
    expect(resetCode).toHaveBeenCalledWith('a1', undefined);
  });

  it('says nothing was changed when the mail failed, and keeps the form open', async () => {
    for (const mail of ['fehlgeschlagen', 'zu_oft', 'nicht_eingerichtet'] as const) {
      resetCode.mockResolvedValue({ mail, mailTo: null } satisfies CodeReset);
      await open('Anna Mit Adresse');
      await clickSend();
      expect(root().querySelector('[data-testid="mail-note"]')!.textContent).toContain('Es wurde nichts geändert');
      expect(root().querySelector('[data-testid="send-form"]')).not.toBeNull();
      expect(root().textContent).not.toMatch(CODE_SHAPE);
    }
  });

  it('sends nothing when the team cancels the question or the form', async () => {
    await open('Anna Mit Adresse');
    confirmSpy.mockReturnValue(false);
    await clickSend();
    expect(resetCode).not.toHaveBeenCalled();
    (Array.from(root().querySelectorAll('button')).find((b) => b.textContent?.includes('Abbrechen')) as HTMLButtonElement).click();
    await settle();
    expect(root().querySelector('[data-testid="send-form"]')).toBeNull();
  });
});

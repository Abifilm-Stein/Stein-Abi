import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { MediaGateway } from '../../core/media/media-gateway';
import { AccountSummary, CodeReset } from '../../core/models';
import { Accounts } from './accounts';

const account = (id: string, name: string, emailMasked: string | null): AccountSummary => ({
  id, name, schoolClass: 'Q2', revoked: false, createdAt: '', lastSeenAt: null,
  unlimitedUntil: null, listNumber: 1, emailMasked, portraitConfirmed: 0, portraitProposed: 0,
  photos: 0, videos: 0, bytes: 0,
});

describe('Accounts page: new code by e-mail', () => {
  const resetCode = vi.fn();
  let fixture: ReturnType<typeof TestBed.createComponent<Accounts>>;
  let confirmSpy: ReturnType<typeof vi.spyOn>;
  const root = () => fixture.nativeElement as HTMLElement;

  const clickNewCode = async (name: string) => {
    const row = Array.from(root().querySelectorAll('tbody tr')).find((r) => r.textContent?.includes(name))!;
    const button = Array.from(row.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Neuer Code'),
    ) as HTMLButtonElement;
    button.click();
    await fixture.whenStable();
    fixture.detectChanges();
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
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => confirmSpy.mockRestore());

  it('shows the masked address (or that none is stored) in the list', () => {
    expect(root().textContent).toContain('✉ a***@gmail.com');
    expect(root().textContent).toContain('keine E-Mail gespeichert');
  });

  it('asks before sending, names the masked address and never shows a code', async () => {
    resetCode.mockResolvedValue({ mail: 'gesendet', mailTo: 'a***@gmail.com' } satisfies CodeReset);
    await clickNewCode('Anna Mit Adresse');
    expect(confirmSpy.mock.calls[0]![0]).toContain('per E-Mail an a***@gmail.com schicken');
    expect(confirmSpy.mock.calls[0]![0]).toContain('Du siehst den Code nicht');
    expect(resetCode).toHaveBeenCalledWith('a1');
    const note = root().querySelector('[data-testid="mail-note"]')!.textContent!;
    expect(note).toContain('per E-Mail an a***@gmail.com gesendet');
    expect(note).toContain('Du siehst ihn nicht');
    // No code-shaped text anywhere on the page.
    expect(root().textContent).not.toMatch(/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/);
  });

  it('does not even call the server for an account without an address', async () => {
    await clickNewCode('Ben Ohne Adresse');
    expect(resetCode).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(root().textContent).toContain('keine E-Mail-Adresse gespeichert');
    expect(root().textContent).toContain('geht es hier nicht');
  });

  it('says nothing was changed when the mail failed or was held back', async () => {
    for (const mail of ['fehlgeschlagen', 'zu_oft', 'nicht_eingerichtet', 'keine_adresse'] as const) {
      resetCode.mockResolvedValue({ mail, mailTo: null } satisfies CodeReset);
      await clickNewCode('Anna Mit Adresse');
      const note = root().querySelector('[data-testid="mail-note"]')!.textContent!;
      expect(note).toContain('Es wurde nichts geändert');
      expect(root().textContent).not.toMatch(/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/);
    }
  });

  it('sends nothing when the team cancels', async () => {
    confirmSpy.mockReturnValue(false);
    await clickNewCode('Anna Mit Adresse');
    expect(resetCode).not.toHaveBeenCalled();
  });
});

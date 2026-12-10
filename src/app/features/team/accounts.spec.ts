import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { MediaGateway } from '../../core/media/media-gateway';
import { AccountSummary, CodeReset } from '../../core/models';
import { Accounts } from './accounts';

const account = (id: string, name: string, emailMasked: string | null): AccountSummary => ({
  id, name, schoolClass: 'Q2', codeHint: 'ABCD', revoked: false, createdAt: '', lastSeenAt: null,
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

  it('asks before sending and names the masked address', async () => {
    resetCode.mockResolvedValue({ code: 'AAAA-BBBB-CCCC', mail: 'gesendet', mailTo: 'a***@gmail.com' } satisfies CodeReset);
    await clickNewCode('Anna Mit Adresse');
    expect(confirmSpy.mock.calls[0]![0]).toContain('per E-Mail an a***@gmail.com geschickt, an niemanden sonst');
    expect(resetCode).toHaveBeenCalledWith('a1');
    expect(root().querySelector('[data-testid="mail-note"]')!.textContent).toContain(
      'auch per E-Mail an a***@gmail.com gesendet',
    );
    expect(root().textContent).toContain('AAAA-BBBB-CCCC');
  });

  it('says that nothing is sent when no address is stored', async () => {
    resetCode.mockResolvedValue({ code: 'DDDD-EEEE-FFFF', mail: 'keine_adresse', mailTo: null } satisfies CodeReset);
    await clickNewCode('Ben Ohne Adresse');
    expect(confirmSpy.mock.calls[0]![0]).toContain('keine E-Mail-Adresse gespeichert, es wird nichts gesendet');
    expect(root().querySelector('[data-testid="mail-note"]')!.textContent).toContain('nichts gesendet');
    expect(root().textContent).toContain('DDDD-EEEE-FFFF');
  });

  it('still shows the code when the mail failed or was held back', async () => {
    for (const mail of ['fehlgeschlagen', 'zu_oft', 'nicht_eingerichtet'] as const) {
      resetCode.mockResolvedValue({ code: 'GGGG-HHHH-JJJJ', mail, mailTo: 'a***@gmail.com' } satisfies CodeReset);
      await clickNewCode('Anna Mit Adresse');
      expect(root().textContent).toContain('GGGG-HHHH-JJJJ');
      expect(root().querySelector('[data-testid="mail-note"]')!.textContent).toContain('Gib den Code selbst weiter');
    }
  });

  it('sends nothing when the team cancels', async () => {
    confirmSpy.mockReturnValue(false);
    await clickNewCode('Anna Mit Adresse');
    expect(resetCode).not.toHaveBeenCalled();
  });
});

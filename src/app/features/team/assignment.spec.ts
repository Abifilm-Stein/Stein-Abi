import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { MediaGateway } from '../../core/media/media-gateway';
import { AccountSummary, MediaItem, subjectState } from '../../core/models';
import { Assignment } from './assignment';

const account = (id: string, name: string, listNumber: number): AccountSummary => ({
  id, name, schoolClass: 'Q2', codeHint: '', revoked: false, createdAt: '', lastSeenAt: null,
  unlimitedUntil: null, listNumber, portraitConfirmed: 0, portraitProposed: 0,
  photos: 0, videos: 0, bytes: 0,
});

const photo = (id: string, extra: Partial<MediaItem> = {}): MediaItem =>
  ({ id, type: 'image', title: `${id}.jpg`, userId: 'u', ...extra }) as MediaItem;

describe('subjectState', () => {
  it('treats a photo without a status as still open', () => {
    expect(subjectState({})).toBe('offen');
    expect(subjectState({ subjectStatus: 'bestaetigt' })).toBe('bestaetigt');
  });
});

describe('Assignment page', () => {
  const setSubject = vi.fn();
  let fixture: ReturnType<typeof TestBed.createComponent<Assignment>>;
  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const buttons = () =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('article button')) as HTMLButtonElement[];

  beforeEach(async () => {
    setSubject.mockReset();
    setSubject.mockResolvedValue({ subjectAccountId: 'a53', subjectNumber: 53, subjectStatus: 'bestaetigt' });
    const gateway = {
      listAll: async () => [
        photo('p1', { subjectStatus: 'vorgeschlagen', subjectNumber: 53, subjectAccountId: 'a53' }),
        photo('p2'),
        photo('p3', { subjectStatus: 'bestaetigt', subjectNumber: 18, subjectAccountId: 'a18' }),
        { ...photo('v1'), type: 'video' } as MediaItem,
      ],
      listAccounts: async () => [account('a53', 'Julian Tim Malik', 53), account('a18', 'Laura Croce', 18)],
      adminSignedUrl: async (id: string) => `https://example.test/${id}.jpg`,
      setSubject,
    };
    await TestBed.configureTestingModule({
      imports: [Assignment],
      providers: [provideRouter([]), { provide: MediaGateway, useValue: gateway }],
    }).compileComponents();
    fixture = TestBed.createComponent(Assignment);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('shows only photos that still need checking, not videos or confirmed ones', () => {
    const cards = (fixture.nativeElement as HTMLElement).querySelectorAll('article');
    expect(cards.length).toBe(2);
    expect(text()).toContain('Julian Tim Malik');
    expect(text()).not.toContain('Laura Croce');
  });

  it('does not confirm anything on its own', () => {
    expect(setSubject).not.toHaveBeenCalled();
  });

  it('sends the number and confirm=true when the team clicks Bestätigen', async () => {
    const confirmButton = buttons().find((b) => b.textContent?.includes('Bestätigen'))!;
    expect(confirmButton.disabled).toBe(false);
    confirmButton.click();
    await fixture.whenStable();
    expect(setSubject).toHaveBeenCalledWith('p1', { listNumber: 53, confirm: true });
  });

  it('marks a suggestion as rejected without confirming it', async () => {
    setSubject.mockResolvedValue({ subjectAccountId: null, subjectNumber: 53, subjectStatus: 'abgelehnt' });
    const rejectButton = buttons().find((b) => b.textContent?.includes('Falsch'))!;
    expect(rejectButton.disabled).toBe(false);
    rejectButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(setSubject).toHaveBeenCalledWith('p1', { reject: true });
    expect(setSubject).not.toHaveBeenCalledWith('p1', expect.objectContaining({ confirm: true }));
    // A rejected photo leaves the list of open photos.
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('article').length).toBe(1);
  });

  it('does not offer "Falsch" for a photo without any suggestion', () => {
    const cards = (fixture.nativeElement as HTMLElement).querySelectorAll('article');
    const reject = Array.from(cards[1]!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Falsch'),
    ) as HTMLButtonElement;
    expect(reject.disabled).toBe(true);
  });

  it('keeps Bestätigen disabled while no valid number is entered', () => {
    const cards = (fixture.nativeElement as HTMLElement).querySelectorAll('article');
    const second = cards[1]!.querySelector('button') as HTMLButtonElement; // p2: no suggestion
    expect(second.textContent).toContain('Bestätigen');
    expect(second.disabled).toBe(true);
  });
});

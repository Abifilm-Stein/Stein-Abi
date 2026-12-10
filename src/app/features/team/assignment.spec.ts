import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { MediaGateway } from '../../core/media/media-gateway';
import { AccountSummary, MediaItem, subjectState } from '../../core/models';
import { Assignment } from './assignment';

const account = (id: string, name: string, listNumber: number): AccountSummary => ({
  id, name, schoolClass: 'Q2', revoked: false, createdAt: '', lastSeenAt: null,
  unlimitedUntil: null, listNumber, emailMasked: null, emailSetBy: null, emailSetAt: null, portraitConfirmed: 0, portraitProposed: 0,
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

describe('Assignment page with many photos and several uploaders', () => {
  const signedUrl = vi.fn(async (id: string) => `https://example.test/${id}.jpg`);
  let fixture: ReturnType<typeof TestBed.createComponent<Assignment>>;
  const root = () => fixture.nativeElement as HTMLElement;
  const images = () => root().querySelectorAll('article img').length;
  const click = async (label: string) => {
    const button = Array.from(root().querySelectorAll('button')).find((b) =>
      b.textContent?.includes(label),
    ) as HTMLButtonElement;
    button.click();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    signedUrl.mockClear();
    const julian = Array.from({ length: 30 }, (_, i) =>
      photo(`j${i}`, { userId: 'uJulian', uploaderName: 'Julian Tim Malik' }),
    );
    const other = Array.from({ length: 3 }, (_, i) =>
      photo(`o${i}`, { userId: 'uOther', uploaderName: 'Anna Beispiel' }),
    );
    await TestBed.configureTestingModule({
      imports: [Assignment],
      providers: [
        provideRouter([]),
        {
          provide: MediaGateway,
          useValue: {
            listAll: async () => [...other, ...julian],
            listAccounts: async () => [account('a53', 'Julian Tim Malik', 53)],
            adminSignedUrl: signedUrl,
            setSubject: vi.fn(),
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Assignment);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('starts with the photos of Julian Tim Malik only', () => {
    expect(root().querySelectorAll('article').length).toBe(12);
    expect(signedUrl).not.toHaveBeenCalledWith('o0');
  });

  it('loads the images of the next cards after "Weitere anzeigen"', async () => {
    expect(images()).toBe(12);
    await click('Weitere anzeigen');
    expect(root().querySelectorAll('article').length).toBe(24);
    expect(images()).toBe(24);
    await click('Weitere anzeigen');
    expect(images()).toBe(30);
  });

  it('switches to another uploader or to everybody', async () => {
    const select = root().querySelector('#as-uploader') as HTMLSelectElement;
    select.value = 'uOther';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root().querySelectorAll('article').length).toBe(3);
    expect(images()).toBe(3);
    select.value = 'alle';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root().querySelectorAll('article').length).toBe(12);
  });
});

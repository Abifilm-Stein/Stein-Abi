import { TestBed } from '@angular/core/testing';
import { MediaGateway } from '../core/media/media-gateway';
import { MediaPreview } from './media-preview';

describe('MediaPreview', () => {
  const adminSignedUrl = vi.fn();

  beforeEach(() => {
    adminSignedUrl.mockReset();
    adminSignedUrl.mockResolvedValue('https://example.test/file');
    TestBed.configureTestingModule({
      providers: [{ provide: MediaGateway, useValue: { adminSignedUrl } }],
    });
  });

  const render = async (type: 'image' | 'video') => {
    const fixture = TestBed.createComponent(MediaPreview);
    fixture.componentRef.setInput('id', 'm1');
    fixture.componentRef.setInput('type', type);
    fixture.componentRef.setInput('title', 'x.jpg');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  };

  it('shows a photo right away, without a click', async () => {
    const fixture = await render('image');
    expect(adminSignedUrl).toHaveBeenCalledWith('m1');
    expect((fixture.nativeElement as HTMLElement).querySelector('img')?.getAttribute('src')).toBe(
      'https://example.test/file',
    );
  });

  it('loads a video only after a click', async () => {
    const fixture = await render('video');
    expect(adminSignedUrl).not.toHaveBeenCalled();
    ((fixture.nativeElement as HTMLElement).querySelector('button') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(adminSignedUrl).toHaveBeenCalledTimes(1);
    expect((fixture.nativeElement as HTMLElement).querySelector('video')).not.toBeNull();
  });

  it('says so when the link cannot be fetched', async () => {
    adminSignedUrl.mockRejectedValue(new Error('x'));
    const fixture = await render('image');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Vorschau nicht verfügbar');
  });
});

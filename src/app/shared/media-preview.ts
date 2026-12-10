import { Component, inject, input, OnInit, signal } from '@angular/core';
import { MediaGateway } from '../core/media/media-gateway';
import { MediaType } from '../core/models';

/**
 * Inline preview for the team: a photo shows up as soon as the card is on
 * screen, a video only after a click (a list of videos must not all download
 * at once). Uses the team's signed link, which the server issues without a
 * download quota.
 */
@Component({
  selector: 'app-media-preview',
  template: `
    @if (type() === 'image') {
      @if (url(); as src) {
        <a [href]="src" target="_blank" rel="noopener" class="block" title="Groß öffnen">
          <img
            [src]="src"
            [alt]="'Vorschau ' + title()"
            loading="lazy"
            class="h-48 w-full rounded-lg bg-surface object-contain"
          />
        </a>
      } @else if (failed()) {
        <p class="rounded-lg bg-surface p-4 text-xs text-muted">Vorschau nicht verfügbar.</p>
      } @else {
        <div class="h-48 animate-pulse rounded-lg bg-surface"></div>
      }
    } @else {
      @if (url(); as src) {
        <video
          [src]="src"
          controls
          playsinline
          preload="metadata"
          class="max-h-64 w-full rounded-lg bg-surface"
        ></video>
        <p class="mt-1 text-xs text-muted">
          Läuft nichts? Manche iPhone-Videos spielt der Browser nicht ab.
          <a [href]="src" target="_blank" rel="noopener" class="underline">In neuem Tab öffnen</a>
        </p>
      } @else if (failed()) {
        <p class="rounded-lg bg-surface p-4 text-xs text-muted">Video nicht verfügbar.</p>
      } @else {
        <button
          type="button"
          class="btn btn-ghost flex h-48 w-full items-center justify-center rounded-lg bg-surface"
          [disabled]="loading()"
          (click)="load()"
        >
          {{ loading() ? 'Wird geladen…' : '▶ Video abspielen' }}
        </button>
      }
    }
  `,
})
export class MediaPreview implements OnInit {
  readonly id = input.required<string>();
  readonly type = input.required<MediaType>();
  readonly title = input('');

  private readonly gateway = inject(MediaGateway);
  protected readonly url = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);

  ngOnInit(): void {
    if (this.type() === 'image') void this.load();
  }

  protected async load(): Promise<void> {
    if (this.loading() || this.url()) return;
    this.loading.set(true);
    this.failed.set(false);
    try {
      this.url.set(await this.gateway.adminSignedUrl(this.id()));
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}

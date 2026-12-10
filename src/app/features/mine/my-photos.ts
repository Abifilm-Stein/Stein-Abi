import { Component, inject, OnInit, signal } from '@angular/core';
import { SessionService } from '../../core/account/session.service';
import { MediaGateway } from '../../core/media/media-gateway';
import { PortraitItem } from '../../core/models';
import { MineTabs } from './mine-tabs';

/**
 * Photos in which the signed-in person is shown. The team has checked each
 * one, nothing unconfirmed ever appears here.
 */
@Component({
  selector: 'app-my-photos',
  imports: [MineTabs],
  template: `
    <div class="mb-6">
      <h1 class="text-3xl font-bold">Fotos von mir</h1>
      <p class="text-muted">Angemeldet als {{ session.account()?.displayName }}</p>
    </div>

    <app-mine-tabs />

    @if (loading()) {
      <div class="grid gap-4 sm:grid-cols-2">
        @for (row of [1, 2]; track row) {
          <div class="card h-64 animate-pulse"></div>
        }
      </div>
    } @else if (loadError()) {
      <div class="card border-danger p-6" role="alert">
        <p class="font-semibold" style="color: var(--danger)">
          Deine Fotos konnten nicht geladen werden.
        </p>
        <button type="button" class="btn btn-ghost btn-sm mt-3" (click)="load()">
          Erneut versuchen
        </button>
      </div>
    } @else if (items().length === 0) {
      <div class="card p-10 text-center">
        <p class="mb-1 font-semibold">Noch kein Foto von dir</p>
        <p class="text-sm text-muted">
          Sobald das Abifilm-Team ein Foto von dir geprüft und zugeordnet hat, erscheint es hier.
        </p>
      </div>
    } @else {
      <div class="grid gap-4 sm:grid-cols-2">
        @for (item of items(); track item.id) {
          <figure class="card overflow-hidden">
            @if (urls()[item.id]; as src) {
              <a [href]="src" target="_blank" rel="noopener">
                <img [src]="src" alt="Foto von dir" loading="lazy" class="w-full object-contain" />
              </a>
            } @else if (failed().has(item.id)) {
              <p class="p-6 text-sm text-muted">Dieses Foto konnte gerade nicht geladen werden.</p>
            } @else {
              <div class="h-64 animate-pulse"></div>
            }
          </figure>
        }
      </div>
    }
  `,
})
export class MyPhotos implements OnInit {
  protected readonly session = inject(SessionService);
  private readonly gateway = inject(MediaGateway);

  protected readonly items = signal<PortraitItem[]>([]);
  protected readonly urls = signal<Record<string, string>>({});
  protected readonly failed = signal<Set<string>>(new Set());
  protected readonly loading = signal(true);
  protected readonly loadError = signal(false);

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadError.set(false);
    try {
      const items = await this.gateway.listPortraits();
      this.items.set(items.filter((item) => item.type === 'image'));
      for (const item of this.items()) {
        this.gateway
          .signedUrl(item.id)
          .then((url) => this.urls.update((u) => ({ ...u, [item.id]: url })))
          .catch(() => this.failed.update((s) => new Set(s).add(item.id)));
      }
    } catch {
      this.loadError.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}

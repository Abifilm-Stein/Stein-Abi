import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MediaGateway } from '../../core/media/media-gateway';
import { AccountSummary, MediaItem, subjectState } from '../../core/models';

type Filter = 'offen' | 'bestaetigt' | 'keine' | 'abgelehnt' | 'alle';

const PAGE = 12;

/**
 * Team page: who is shown in which photo?
 *
 * Every photo shows one person holding a number plate. A suggestion (read from
 * the plate) is only a guess until the team clicks "Bestätigen". Only then the
 * person sees the photo under "Fotos von mir".
 */
@Component({
  selector: 'app-assignment',
  imports: [RouterLink],
  template: `
    <div class="mb-8 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 class="text-3xl font-bold">Fotos zuordnen</h1>
        <p class="text-muted">
          Prüfe pro Foto, ob die Nummer auf dem Schild zur Person passt, und bestätige.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <a routerLink="/team/uebersicht" class="btn btn-ghost btn-sm">Alle Dateien</a>
        <a routerLink="/team/konten" class="btn btn-ghost btn-sm">Konten</a>
      </div>
    </div>

    <div class="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
      <div class="card p-4">
        <p class="text-2xl font-bold">{{ count().offen }}</p>
        <p class="text-xs text-muted">noch zu prüfen</p>
      </div>
      <div class="card p-4">
        <p class="text-2xl font-bold">{{ count().abgelehnt }}</p>
        <p class="text-xs text-muted">abgelehnt, wird neu geprüft</p>
      </div>
      <div class="card p-4">
        <p class="text-2xl font-bold">{{ count().bestaetigt }}</p>
        <p class="text-xs text-muted">bestätigt</p>
      </div>
      <div class="card p-4">
        <p class="text-2xl font-bold">{{ count().keine }}</p>
        <p class="text-xs text-muted">ohne erkennbare Person</p>
      </div>
      <div class="card p-4">
        <p class="text-2xl font-bold">{{ missing().length }}</p>
        <p class="text-xs text-muted">Personen ohne bestätigtes Foto</p>
      </div>
    </div>

    <div class="card mb-6 flex flex-wrap items-center gap-3 p-4">
      <label for="as-uploader" class="field-label mb-0">Hochgeladen von</label>
      <select
        id="as-uploader"
        class="field-input w-auto"
        [value]="uploader()"
        (change)="setUploader($event)"
      >
        <option value="alle">Alle ({{ items().length }})</option>
        @for (u of uploaders(); track u.id) {
          <option [value]="u.id">{{ u.name }} ({{ u.count }})</option>
        }
      </select>
      <label for="as-filter" class="field-label mb-0">Anzeigen</label>
      <select
        id="as-filter"
        class="field-input w-auto"
        [value]="filter()"
        (change)="setFilter($event)"
      >
        <option value="offen">Noch zu prüfen</option>
        <option value="abgelehnt">Abgelehnt (Claude prüft neu)</option>
        <option value="bestaetigt">Bestätigt</option>
        <option value="keine">Ohne erkennbare Person</option>
        <option value="alle">Alle Fotos</option>
      </select>
      <details class="ml-auto text-sm">
        <summary class="cursor-pointer font-semibold">Wer noch fehlt ({{ missing().length }})</summary>
        <ul class="mt-2 max-h-64 overflow-y-auto">
          @for (a of missing(); track a.id) {
            <li>{{ a.listNumber }} · {{ a.name }}</li>
          }
        </ul>
      </details>
    </div>

    @if (message()) {
      <p class="card mb-6 p-4 text-sm" role="alert">{{ message() }}</p>
    }

    @if (loading()) {
      <div class="card h-32 animate-pulse p-4"></div>
    } @else if (failed()) {
      <p class="card p-6 text-sm" role="alert">Die Fotos konnten nicht geladen werden.</p>
    } @else if (shown().length === 0) {
      <p class="card p-6 text-center text-muted">Hier ist nichts (mehr) zu tun.</p>
    } @else {
      <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        @for (item of shown(); track item.id) {
          <article class="card overflow-hidden" [attr.data-state]="state(item)">
            <a [href]="urls()[item.id] ?? null" target="_blank" rel="noopener" class="block bg-surface">
              @if (urls()[item.id]; as src) {
                <img
                  [src]="src"
                  [alt]="'Foto ' + item.title"
                  loading="lazy"
                  class="h-80 w-full object-contain"
                />
              } @else {
                <div class="h-80 animate-pulse"></div>
              }
            </a>
            <div class="space-y-3 p-4">
              <div class="flex items-start justify-between gap-2">
                <p class="truncate text-xs text-muted">{{ item.title }}</p>
                <span
                  class="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold"
                  [class.bg-primary-soft]="state(item) === 'bestaetigt'"
                  [class.text-primary-ink]="state(item) === 'bestaetigt'"
                  [class.bg-warn-soft]="state(item) !== 'bestaetigt'"
                  [style.color]="state(item) === 'bestaetigt' ? null : 'var(--warn)'"
                >
                  {{ label(item) }}
                </span>
              </div>

              <div>
                <label [for]="'nr-' + item.id" class="field-label">Nummer auf dem Schild</label>
                <div class="flex items-center gap-2">
                  <input
                    [id]="'nr-' + item.id"
                    class="field-input w-24 text-center text-lg font-bold"
                    inputmode="numeric"
                    maxlength="3"
                    [value]="draft(item)"
                    (input)="setDraft(item, $event)"
                    (keydown.enter)="confirm(item)"
                  />
                  <p class="min-w-0 flex-1 text-sm">
                    @if (person(item); as p) {
                      <strong>{{ p.name }}</strong>
                    } @else if (draft(item)) {
                      <span style="color: var(--danger)">Keine Person mit dieser Nummer</span>
                    } @else {
                      <span class="text-muted">Keine Nummer eingetragen</span>
                    }
                  </p>
                </div>
              </div>

              <div class="flex flex-wrap gap-2">
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  [disabled]="!person(item) || busy().has(item.id) || isSavedConfirmed(item)"
                  (click)="confirm(item)"
                >
                  Bestätigen
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  [disabled]="busy().has(item.id) || !canReject(item)"
                  (click)="reject(item)"
                >
                  Falsch, nochmal prüfen
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  [disabled]="busy().has(item.id) || state(item) === 'keine'"
                  (click)="none(item)"
                >
                  Niemand erkennbar
                </button>
              </div>
            </div>
          </article>
        }
      </div>

      @if (hasMore()) {
        <div class="mt-6 text-center">
          <button type="button" class="btn btn-ghost" (click)="showMore()">
            Weitere anzeigen
          </button>
        </div>
      }
    }
  `,
})
export class Assignment implements OnInit {
  private readonly gateway = inject(MediaGateway);

  protected readonly PAGE = PAGE;
  protected readonly items = signal<MediaItem[]>([]);
  protected readonly accounts = signal<AccountSummary[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly message = signal<string | null>(null);
  protected readonly filter = signal<Filter>('offen');
  protected readonly limit = signal(PAGE);
  /** Id of the uploading account whose photos are shown, or 'alle'. */
  protected readonly uploader = signal<string>('alle');
  protected readonly urls = signal<Record<string, string>>({});
  protected readonly drafts = signal<Record<string, string>>({});
  protected readonly busy = signal<Set<string>>(new Set());
  private readonly requested = new Set<string>();

  private readonly byNumber = computed(() => {
    const map = new Map<number, AccountSummary>();
    for (const a of this.accounts()) if (a.listNumber != null) map.set(a.listNumber, a);
    return map;
  });
  private readonly byId = computed(() => new Map(this.accounts().map((a) => [a.id, a])));

  protected readonly uploaders = computed(() => {
    const byUser = new Map<string, { id: string; name: string; count: number }>();
    for (const item of this.items()) {
      const entry = byUser.get(item.userId) ?? {
        id: item.userId,
        name: item.uploaderName || 'Unbekannt',
        count: 0,
      };
      entry.count++;
      byUser.set(item.userId, entry);
    }
    return [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
  });

  /** Photos of the chosen uploader (all uploaders if none is chosen). */
  private readonly scoped = computed(() => {
    const id = this.uploader();
    return id === 'alle' ? this.items() : this.items().filter((item) => item.userId === id);
  });

  protected readonly count = computed(() => {
    const total = { offen: 0, bestaetigt: 0, keine: 0, abgelehnt: 0 };
    for (const item of this.scoped()) {
      const state = subjectState(item);
      if (state === 'bestaetigt') total.bestaetigt++;
      else if (state === 'keine') total.keine++;
      else if (state === 'abgelehnt') total.abgelehnt++;
      else total.offen++;
    }
    return total;
  });

  /** People with a list number who have no confirmed photo yet. */
  protected readonly missing = computed(() => {
    const done = new Set(
      this.items()
        .filter((i) => i.subjectStatus === 'bestaetigt' && i.subjectAccountId)
        .map((i) => i.subjectAccountId!),
    );
    return this.accounts()
      .filter((a) => a.listNumber != null && !done.has(a.id))
      .sort((a, b) => a.listNumber! - b.listNumber!);
  });

  private readonly matching = computed(() => {
    const mode = this.filter();
    return this.scoped().filter((item) => {
      const state = subjectState(item);
      if (mode === 'alle') return true;
      if (mode === 'offen') return state === 'offen' || state === 'vorgeschlagen';
      return state === mode;
    });
  });
  protected readonly shown = computed(() => this.matching().slice(0, this.limit()));
  protected readonly hasMore = computed(() => this.matching().length > this.limit());

  ngOnInit(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [items, accounts] = await Promise.all([
        this.gateway.listAll(),
        this.gateway.listAccounts(),
      ]);
      // Photos only. Videos cannot be checked at a glance here.
      this.items.set(items.filter((item) => item.type === 'image'));
      this.accounts.set(accounts);
      // Start with Julian's photos (the number plates); everyone else via the select.
      const julian = this.uploaders().find((u) => /julian/i.test(u.name) && /malik/i.test(u.name));
      if (julian) this.uploader.set(julian.id);
      this.loadVisibleUrls();
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected state(item: MediaItem) {
    return subjectState(item);
  }

  protected label(item: MediaItem): string {
    switch (subjectState(item)) {
      case 'bestaetigt':
        return 'bestätigt';
      case 'keine':
        return 'niemand erkennbar';
      case 'abgelehnt':
        return 'abgelehnt, wird neu geprüft';
      case 'vorgeschlagen':
        return 'Vorschlag, bitte prüfen';
      default:
        return 'noch kein Vorschlag';
    }
  }

  /** The number field shows what was typed, otherwise the saved number. */
  protected draft(item: MediaItem): string {
    const typed = this.drafts()[item.id];
    if (typed !== undefined) return typed;
    return item.subjectNumber != null ? String(item.subjectNumber) : '';
  }

  protected person(item: MediaItem): AccountSummary | null {
    const number = Number.parseInt(this.draft(item), 10);
    return Number.isFinite(number) ? (this.byNumber().get(number) ?? null) : null;
  }

  /** True if this photo is already confirmed for exactly the person shown now. */
  protected isSavedConfirmed(item: MediaItem): boolean {
    return item.subjectStatus === 'bestaetigt' && item.subjectAccountId === this.person(item)?.id;
  }

  protected setDraft(item: MediaItem, event: Event): void {
    const value = (event.target as HTMLInputElement).value.replace(/\D/g, '');
    this.drafts.update((d) => ({ ...d, [item.id]: value }));
  }

  protected setFilter(event: Event): void {
    this.filter.set((event.target as HTMLSelectElement).value as Filter);
    this.limit.set(PAGE);
    this.loadVisibleUrls();
  }

  protected setUploader(event: Event): void {
    this.uploader.set((event.target as HTMLSelectElement).value);
    this.limit.set(PAGE);
    this.loadVisibleUrls();
  }

  /** "Weitere anzeigen": the new cards need their signed links, too. */
  protected showMore(): void {
    this.limit.set(this.limit() + PAGE);
    this.loadVisibleUrls();
  }

  protected async confirm(item: MediaItem): Promise<void> {
    const person = this.person(item);
    if (!person || this.isSavedConfirmed(item)) return;
    await this.save(item, () =>
      this.gateway.setSubject(item.id, { listNumber: person.listNumber!, confirm: true }),
    );
  }

  /** Only a suggestion or a confirmation can be wrong. */
  protected canReject(item: MediaItem): boolean {
    const state = subjectState(item);
    return state === 'vorgeschlagen' || state === 'bestaetigt';
  }

  protected async reject(item: MediaItem): Promise<void> {
    if (!this.canReject(item)) return;
    await this.save(item, () => this.gateway.setSubject(item.id, { reject: true }));
  }

  protected async none(item: MediaItem): Promise<void> {
    await this.save(item, () => this.gateway.setSubject(item.id, { none: true }));
  }

  private async save(
    item: MediaItem,
    call: () => ReturnType<MediaGateway['setSubject']>,
  ): Promise<void> {
    this.message.set(null);
    this.busy.update((s) => new Set(s).add(item.id));
    try {
      const result = await call();
      this.items.update((list) =>
        list.map((i) => (i.id === item.id ? { ...i, ...result } : i)),
      );
      this.drafts.update((d) => {
        const { [item.id]: _removed, ...rest } = d;
        return rest;
      });
      this.loadVisibleUrls();
    } catch {
      this.message.set('Das Speichern hat nicht geklappt. Bitte versuche es noch einmal.');
    } finally {
      this.busy.update((s) => {
        const next = new Set(s);
        next.delete(item.id);
        return next;
      });
    }
  }

  /** Signed links are fetched only for photos that are on screen. */
  private loadVisibleUrls(): void {
    for (const item of this.shown()) {
      if (this.requested.has(item.id)) continue;
      this.requested.add(item.id);
      this.gateway
        .adminSignedUrl(item.id)
        .then((url) => this.urls.update((u) => ({ ...u, [item.id]: url })))
        .catch(() => this.requested.delete(item.id));
    }
  }
}

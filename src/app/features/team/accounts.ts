import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MediaGateway } from '../../core/media/media-gateway';
import { AccountSummary, CodeMailStatus } from '../../core/models';
import { formatBytes } from '../../core/upload/file-validation';

type Filter = 'alle' | 'nie' | 'ohne' | 'mit' | 'ohnefoto';

@Component({
  selector: 'app-accounts',
  imports: [RouterLink],
  template: `
    <div class="mb-8 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 class="text-3xl font-bold">Konten</h1>
        <p class="text-muted">{{ accounts().length }} Personen</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <a routerLink="/team/zuordnung" class="btn btn-ghost btn-sm">Fotos zuordnen</a>
        <a routerLink="/team/uebersicht" class="btn btn-ghost btn-sm">Alle Dateien</a>
      </div>
    </div>

    <div class="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div class="card p-4">
        <p class="text-2xl font-bold">{{ signedIn() }} / {{ accounts().length }}</p>
        <p class="text-xs text-muted">haben sich angemeldet</p>
      </div>
      <div class="card p-4">
        <p class="text-2xl font-bold">{{ uploaders() }}</p>
        <p class="text-xs text-muted">haben hochgeladen</p>
      </div>
      <div class="card p-4">
        <p class="text-2xl font-bold">{{ totalPhotos() }}</p>
        <p class="text-xs text-muted">Fotos</p>
      </div>
      <div class="card p-4">
        <p class="text-2xl font-bold">{{ totalVideos() }}</p>
        <p class="text-xs text-muted">Videos</p>
      </div>
    </div>

    <div class="card mb-6 grid gap-4 p-4 sm:grid-cols-2">
      <div>
        <label for="acc-filter" class="field-label">Anzeigen</label>
        <select
          id="acc-filter"
          class="field-input"
          [value]="filter()"
          (change)="filter.set(readFilter($event))"
        >
          <option value="alle">Alle</option>
          <option value="nie">Noch nie angemeldet</option>
          <option value="ohne">Angemeldet, nichts hochgeladen</option>
          <option value="mit">Mit Uploads</option>
          <option value="ohnefoto">Ohne bestätigtes Porträtfoto</option>
        </select>
      </div>
      <div>
        <label for="acc-search" class="field-label">Suche</label>
        <input
          id="acc-search"
          class="field-input"
          placeholder="Name"
          [value]="search()"
          (input)="search.set(readValue($event))"
        />
      </div>
    </div>

    @if (issued(); as code) {
      <div class="card mb-6 border-warn p-4" role="status">
        <p class="text-sm">
          Neuer Code für <strong>{{ code.name }}</strong
          >. Er wird nur jetzt angezeigt. Der alte Code gilt nicht mehr.
        </p>
        <p class="mt-2 font-mono text-2xl font-bold tracking-widest">{{ code.value }}</p>
        <p class="mt-2 text-sm" data-testid="mail-note">{{ mailNote(code) }}</p>
        <button type="button" class="btn btn-ghost btn-sm mt-3" (click)="issued.set(null)">
          Notiert, schließen
        </button>
      </div>
    }
    @if (resetError()) {
      <p class="card mb-6 p-4 text-sm" role="alert">{{ resetError() }}</p>
    }

    @if (loading()) {
      <div class="card h-32 animate-pulse p-4"></div>
    } @else if (failed()) {
      <p class="card p-6 text-sm" role="alert">Die Konten konnten nicht geladen werden.</p>
    } @else {
      <div class="card overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead class="text-xs text-muted">
            <tr>
              <th class="p-3">Nr.</th>
              <th class="p-3">Name</th>
              <th class="p-3">Stufe</th>
              <th class="p-3">Porträt</th>
              <th class="p-3">Zuletzt angemeldet</th>
              <th class="p-3">Fotos</th>
              <th class="p-3">Videos</th>
              <th class="p-3">Volumen</th>
              <th class="p-3"><span class="sr-only">Aktion</span></th>
            </tr>
          </thead>
          <tbody>
            @for (a of filtered(); track a.id) {
              <tr class="border-t border-line">
                <td class="p-3 text-muted">{{ a.listNumber ?? '–' }}</td>
                <td class="p-3 font-semibold">
                  @if (a.photos + a.videos > 0) {
                    <a
                      class="underline"
                      routerLink="/team/uebersicht"
                      [queryParams]="{ suche: a.name }"
                      >{{ a.name }}</a
                    >
                  } @else {
                    {{ a.name }}
                  }
                  @if (a.revoked) {
                    <span class="ml-1 text-xs text-muted">(gesperrt)</span>
                  }
                  <span class="block text-xs font-normal text-muted">
                    {{ a.emailMasked ? '✉ ' + a.emailMasked : 'keine E-Mail gespeichert' }}
                  </span>
                </td>
                <td class="p-3">{{ a.schoolClass }}</td>
                <td class="p-3">
                  @if (a.portraitConfirmed > 0) {
                    <span title="bestätigt">✓ {{ a.portraitConfirmed }}</span>
                  } @else if (a.portraitProposed > 0) {
                    <span class="text-muted" title="Vorschlag, noch nicht bestätigt">?</span>
                  } @else {
                    <span class="text-muted">–</span>
                  }
                </td>
                <td class="p-3">{{ seen(a) }}</td>
                <td class="p-3">{{ a.photos }}</td>
                <td class="p-3">{{ a.videos }}</td>
                <td class="p-3">{{ bytes(a.bytes) }}</td>
                <td class="p-3">
                  <button type="button" class="btn btn-ghost btn-sm" (click)="reset(a)">
                    Neuer Code
                  </button>
                  @if (a.unlimitedUntil) {
                    <button type="button" class="btn btn-ghost btn-sm" (click)="unlimited(a, false)">
                      Freigabe beenden
                    </button>
                    <span class="ml-1 text-xs text-muted">unbegrenzt bis {{ until(a) }}</span>
                  } @else {
                    <button type="button" class="btn btn-ghost btn-sm" (click)="unlimited(a, true)">
                      24 h unbegrenzt
                    </button>
                  }
                </td>
              </tr>
            } @empty {
              <tr>
                <td class="p-6 text-center text-muted" colspan="9">Nichts gefunden</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class Accounts implements OnInit {
  private readonly gateway = inject(MediaGateway);

  protected readonly accounts = signal<AccountSummary[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly filter = signal<Filter>('alle');
  protected readonly search = signal('');
  protected readonly bytes = formatBytes;
  protected readonly issued = signal<{ name: string; value: string; mail: CodeMailStatus; mailTo: string | null } | null>(null);
  protected readonly resetError = signal<string | null>(null);

  protected readonly signedIn = computed(() => this.accounts().filter((a) => a.lastSeenAt).length);
  protected readonly uploaders = computed(
    () => this.accounts().filter((a) => a.photos + a.videos > 0).length,
  );
  protected readonly totalPhotos = computed(() =>
    this.accounts().reduce((sum, a) => sum + a.photos, 0),
  );
  protected readonly totalVideos = computed(() =>
    this.accounts().reduce((sum, a) => sum + a.videos, 0),
  );

  protected readonly filtered = computed(() => {
    const mode = this.filter();
    const needle = this.search().trim().toLowerCase();
    return this.accounts().filter((a) => {
      const uploads = a.photos + a.videos;
      if (mode === 'nie' && a.lastSeenAt) return false;
      if (mode === 'ohne' && (!a.lastSeenAt || uploads > 0)) return false;
      if (mode === 'mit' && uploads === 0) return false;
      if (mode === 'ohnefoto' && a.portraitConfirmed > 0) return false;
      return !needle || a.name.toLowerCase().includes(needle);
    });
  });

  ngOnInit(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.accounts.set(await this.gateway.listAccounts());
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  protected mailNote(issued: { mail: CodeMailStatus; mailTo: string | null }): string {
    switch (issued.mail) {
      case 'gesendet':
        return `Der Code wurde auch per E-Mail an ${issued.mailTo} gesendet.`;
      case 'keine_adresse':
        return 'Für dieses Konto ist keine E-Mail-Adresse gespeichert, es wurde nichts gesendet. Gib den Code selbst weiter.';
      case 'zu_oft':
        return 'Es wurden schon mehrere Mails an dieses Konto gesendet (Grenze pro Stunde). Diesmal wurde nichts gesendet. Gib den Code selbst weiter.';
      case 'nicht_eingerichtet':
        return 'Der Mail-Versand ist auf dem Server nicht eingerichtet, es wurde nichts gesendet. Gib den Code selbst weiter.';
      default:
        return `Die E-Mail an ${issued.mailTo ?? 'die gespeicherte Adresse'} konnte nicht gesendet werden. Gib den Code selbst weiter.`;
    }
  }

  protected async reset(account: AccountSummary): Promise<void> {
    const mailPart = account.emailMasked
      ? ` Der neue Code wird per E-Mail an ${account.emailMasked} geschickt, an niemanden sonst.`
      : ' Für dieses Konto ist keine E-Mail-Adresse gespeichert, es wird nichts gesendet.';
    if (
      !confirm(
        `Neuen Code für ${account.name} vergeben? Der alte Code funktioniert danach nicht mehr.${mailPart}`,
      )
    ) {
      return;
    }
    this.resetError.set(null);
    try {
      const result = await this.gateway.resetCode(account.id);
      this.issued.set({ name: account.name, value: result.code, mail: result.mail, mailTo: result.mailTo });
    } catch {
      this.resetError.set('Der Code konnte nicht erneuert werden.');
    }
  }

  protected async unlimited(account: AccountSummary, enabled: boolean): Promise<void> {
    if (
      enabled &&
      !confirm(`${account.name} für 24 Stunden ohne Upload-Limit freigeben?`)
    ) {
      return;
    }
    this.resetError.set(null);
    try {
      const until = await this.gateway.setUnlimited(account.id, enabled);
      this.accounts.update((list) =>
        list.map((a) => (a.id === account.id ? { ...a, unlimitedUntil: until } : a)),
      );
    } catch {
      this.resetError.set('Die Freigabe konnte nicht geändert werden.');
    }
  }

  protected until(account: AccountSummary): string {
    if (!account.unlimitedUntil) return '';
    return new Date(account.unlimitedUntil).toLocaleString('de-DE', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  protected seen(account: AccountSummary): string {
    if (!account.lastSeenAt) return 'noch nie';
    return new Date(account.lastSeenAt).toLocaleString('de-DE', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  protected readValue(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected readFilter(event: Event): Filter {
    return (event.target as HTMLSelectElement).value as Filter;
  }
}

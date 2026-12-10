import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MediaGateway } from '../../core/media/media-gateway';
import { AccountSummary, CodeMailStatus } from '../../core/models';
import { formatBytes } from '../../core/upload/file-validation';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

    @if (sending(); as account) {
      <form class="card mb-6 p-4" (submit)="$event.preventDefault(); send(account)" data-testid="send-form">
        <p class="text-sm">
          Neuer Code für <strong>{{ account.name }}</strong
          >. Du siehst den Code nicht, er geht nur per E-Mail an die Adresse unten. Der alte Code
          gilt danach nicht mehr.
        </p>
        <label for="acc-mail" class="field-label mt-3">E-Mail-Adresse</label>
        <input
          id="acc-mail"
          type="email"
          class="field-input max-w-md"
          autocomplete="off"
          [placeholder]="account.emailMasked ? 'leer lassen = an ' + account.emailMasked : 'name@beispiel.de'"
          [value]="mailInput()"
          (input)="mailInput.set(readValue($event))"
        />
        <p class="mt-1 text-xs text-muted">
          @if (account.emailMasked) {
            Gespeichert ist {{ account.emailMasked }}. Wenn du eine andere Adresse einträgst, wird
            sie beim Konto gespeichert.
          } @else {
            Für dieses Konto ist noch keine Adresse gespeichert. Sie wird beim Konto gespeichert.
          }
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button type="submit" class="btn btn-primary btn-sm" [disabled]="!canSend(account) || sendingNow()">
            Verschicken
          </button>
          <button type="button" class="btn btn-ghost btn-sm" (click)="cancelSend()">Abbrechen</button>
        </div>
      </form>
    }

    @if (issued(); as result) {
      <div class="card mb-6 border-warn p-4" role="status">
        <p class="text-sm" data-testid="mail-note">
          <strong>{{ result.name }}</strong
          >: {{ mailNote(result) }}
        </p>
        <button type="button" class="btn btn-ghost btn-sm mt-3" (click)="issued.set(null)">
          Schließen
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
                    @if (a.emailSetBy) {
                      <br />eingetragen von {{ a.emailSetBy }}
                    }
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
  protected readonly issued = signal<{ name: string; mail: CodeMailStatus; mailTo: string | null } | null>(null);
  protected readonly resetError = signal<string | null>(null);
  /** Account for which the "send new code" form is open. */
  protected readonly sending = signal<AccountSummary | null>(null);
  protected readonly mailInput = signal('');
  protected readonly sendingNow = signal(false);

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

  protected mailNote(result: { mail: CodeMailStatus; mailTo: string | null }): string {
    switch (result.mail) {
      case 'gesendet':
        return `Der neue Code wurde per E-Mail an ${result.mailTo} gesendet. Du siehst ihn nicht. Der alte Code gilt nicht mehr.`;
      case 'keine_adresse':
        return 'Für dieses Konto ist keine E-Mail-Adresse gespeichert. Es wurde nichts geändert, der bisherige Code gilt weiter.';
      case 'zu_oft':
        return 'Es wurden schon mehrere Mails an dieses Konto gesendet (Grenze pro Stunde). Es wurde nichts geändert, versuche es später noch einmal.';
      case 'nicht_eingerichtet':
        return 'Der Mail-Versand ist auf dem Server nicht eingerichtet. Es wurde nichts geändert, der bisherige Code gilt weiter.';
      default:
        return `Die E-Mail an ${result.mailTo ?? 'die gespeicherte Adresse'} konnte nicht gesendet werden. Es wurde nichts geändert, der bisherige Code gilt weiter.`;
    }
  }

  /** "Neuer Code" opens the form; nothing is sent yet. */
  protected reset(account: AccountSummary): void {
    this.resetError.set(null);
    this.issued.set(null);
    this.mailInput.set('');
    this.sending.set(account);
  }

  protected cancelSend(): void {
    this.sending.set(null);
    this.mailInput.set('');
  }

  private typedAddress(): string {
    return this.mailInput().trim().toLowerCase();
  }

  /** Needs an address: the typed one, or the one already stored. */
  protected canSend(account: AccountSummary): boolean {
    const typed = this.typedAddress();
    return typed ? EMAIL.test(typed) : account.emailMasked !== null;
  }

  protected async send(account: AccountSummary): Promise<void> {
    if (!this.canSend(account) || this.sendingNow()) return;
    const typed = this.typedAddress();
    const target = typed || `der gespeicherten Adresse ${account.emailMasked}`;
    if (
      !confirm(
        `Neuen Code für ${account.name} an ${target} schicken? Du siehst den Code nicht. Der alte Code funktioniert danach nicht mehr.`,
      )
    ) {
      return;
    }
    this.resetError.set(null);
    this.sendingNow.set(true);
    try {
      const result = await this.gateway.resetCode(account.id, typed || undefined);
      this.issued.set({ name: account.name, mail: result.mail, mailTo: result.mailTo });
      if (result.mail === 'gesendet') {
        this.sending.set(null);
        this.mailInput.set('');
        if (typed) await this.load();
      }
    } catch {
      this.resetError.set('Der Code konnte nicht erneuert werden.');
    } finally {
      this.sendingNow.set(false);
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

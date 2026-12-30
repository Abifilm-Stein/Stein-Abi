import { Injectable, signal } from '@angular/core';
import { isDemoMode, runtimeConfig } from './runtime-config';

/** Per attempt, before the server counts as offline. The data disk sleeps when
 * nobody uses it and takes about 10 seconds to wake up. */
const TIMEOUT_MS = 9000;
/** Pause between checks while it is offline. */
const RETRY_MS = 15_000;

/**
 * Whether the server with the database can be reached.
 *
 * Checked when the site opens and whenever the browser comes back to the tab.
 * While it is offline, the check repeats by itself, so the page opens up again
 * without a reload. The site is shown until the first answer, because almost
 * always everything is fine and nobody should wait for that.
 */
@Injectable({ providedIn: 'root' })
export class ServerStatus {
  readonly offline = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;

  start(): void {
    if (isDemoMode) return;
    void this.check();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.check();
    });
  }

  async check(): Promise<void> {
    if (this.running) return;
    this.running = true;
    clearTimeout(this.timer);
    // One lost request on a phone is not an offline server: ask twice.
    const online = (await this.ask()) || (await this.ask());
    this.running = false;
    this.offline.set(!online);
    if (!online) this.timer = setTimeout(() => void this.check(), RETRY_MS);
  }

  private async ask(): Promise<boolean> {
    try {
      const response = await fetch(`${runtimeConfig.apiBaseUrl.replace(/\/$/, '')}/healthz`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}

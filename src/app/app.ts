import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { isDemoMode } from './core/runtime-config';
import { ServerStatus } from './core/server-status';
import { SiteFooter } from './shared/site-footer';
import { SiteHeader } from './shared/site-header';

@Component({
  imports: [RouterOutlet, SiteHeader, SiteFooter],
  selector: 'app-root',
  templateUrl: './app.html',
  host: { class: 'flex min-h-dvh flex-col' },
})
export class App {
  protected readonly demoMode = isDemoMode;
  protected readonly server = inject(ServerStatus);
  private readonly router = inject(Router);

  /** The legal pages need no server and must always be readable. */
  protected readonly legalPage = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => /^\/(datenschutz|impressum|einwilligung)/.test(this.router.url)),
    ),
    { initialValue: false },
  );

  constructor() {
    this.server.start();
  }
}

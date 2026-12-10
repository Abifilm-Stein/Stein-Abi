import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

/** The two pages of the personal area: own uploads and photos of me. */
@Component({
  selector: 'app-mine-tabs',
  imports: [RouterLink, RouterLinkActive],
  template: `
    <nav class="mb-6 flex gap-2 border-b border-line" aria-label="Mein Bereich">
      <a
        routerLink="/meine-beitraege"
        routerLinkActive="border-b-2 border-primary text-primary-ink"
        class="-mb-px px-3 py-2 text-sm font-semibold hover:bg-primary-soft"
        >Meine Dateien</a
      >
      <a
        routerLink="/meine-fotos"
        routerLinkActive="border-b-2 border-primary text-primary-ink"
        class="-mb-px px-3 py-2 text-sm font-semibold hover:bg-primary-soft"
        >Fotos von mir</a
      >
    </nav>
  `,
})
export class MineTabs {}

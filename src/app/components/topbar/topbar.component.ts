import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { AppStateService } from '../../services/app-state.service';
import { FirebaseCollabService } from '../../services/firebase-collab.service';

@Component({
  selector: 'app-topbar',
  standalone: true,
  imports: [FormsModule, ButtonModule, TooltipModule],
  templateUrl: './topbar.component.html',
  styleUrl: './topbar.component.scss',
})
export class TopbarComponent {
  readonly state = inject(AppStateService);
  readonly collab = inject(FirebaseCollabService);

  onPrevPage(): void {
    this.state.goToAdjacentPage(-1);
  }

  onNextPage(): void {
    this.state.goToAdjacentPage(1);
  }
}

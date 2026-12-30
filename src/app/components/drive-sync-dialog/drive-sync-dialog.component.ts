import { Component, computed, effect, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { MessageService } from 'primeng/api';
import { AppStateService } from '../../services/app-state.service';
import { GoogleDriveSyncService } from '../../services/google-drive-sync.service';

@Component({
  selector: 'app-drive-sync-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule, DialogModule, ButtonModule, InputTextModule],
  templateUrl: './drive-sync-dialog.component.html',
  styleUrl: './drive-sync-dialog.component.scss',
})
export class DriveSyncDialogComponent {
  readonly state = inject(AppStateService);
  readonly drive = inject(GoogleDriveSyncService);
  private readonly messageService = inject(MessageService);

  clientIdInput = '';
  clientSecretInput = '';
  readonly setupExpanded = signal<boolean>(true);

  constructor() {
    effect(() => {
      if (this.state.driveDialogOpen()) {
        this.clientIdInput = this.drive.clientId();
        this.clientSecretInput = '';
        this.setupExpanded.set(!this.drive.connected());
        if (this.drive.connected()) {
          void this.drive.refreshRemoteInfo();
        }
      }
    });
  }

  get visible(): boolean {
    return this.state.driveDialogOpen();
  }

  set visible(val: boolean) {
    if (val) this.state.openDriveDialog();
    else this.state.closeDriveDialog();
  }

  readonly localSummary = computed(() => {
    const workspaces = this.state.workspaces();
    const pages = workspaces.reduce(
      (sum, ws) => sum + ws.projects.reduce((pSum, p) => pSum + p.pages.length, 0),
      0
    );
    return {
      workspaces: workspaces.length,
      pages,
    };
  });

  async onSignIn(): Promise<void> {
    const ok = await this.drive.signIn(this.clientIdInput, this.clientSecretInput);
    if (ok) {
      this.setupExpanded.set(false);
      this.messageService.add({
        severity: 'success',
        summary: 'Google Drive Connected',
        detail: this.drive.email() ? `Signed in as ${this.drive.email()}` : 'Ready to sync.',
        life: 2500,
      });
    }
  }

  async onSignOut(): Promise<void> {
    await this.drive.signOut();
    this.setupExpanded.set(true);
    this.messageService.add({
      severity: 'info',
      summary: 'Signed Out',
      detail: 'Disconnected Google Drive sync on this device.',
      life: 2000,
    });
  }

  async onSmartSync(): Promise<void> {
    const res = await this.drive.syncSmart();
    if (!res.ok) return;

    if (res.uploadedOnly) {
      this.messageService.add({
        severity: 'success',
        summary: 'Uploaded to Google Drive',
        detail: 'Created DiffWorkbench/diffworkbench-sync.json in your Drive.',
        life: 2600,
      });
      return;
    }

    const s = res.stats;
    const summaryParts: string[] = [];
    if (s?.addedWorkspaces) summaryParts.push(`+${s.addedWorkspaces} workspace(s)`);
    if (s?.addedPages) summaryParts.push(`+${s.addedPages} new page(s)`);
    if (s?.updatedFromRemote) summaryParts.push(`${s.updatedFromRemote} updated from Drive`);
    this.messageService.add({
      severity: 'success',
      summary: 'Google Drive Synced',
      detail:
        summaryParts.length > 0
          ? `Merged (${summaryParts.join(', ')}) and updated Drive.`
          : 'All devices are up to date.',
      life: 2800,
    });
  }

  async onPushNow(): Promise<void> {
    const ok = await this.drive.pushNow(false);
    if (ok) {
      this.messageService.add({
        severity: 'success',
        summary: 'Pushed to Google Drive',
        detail: 'Local SQLite/IndexedDB state uploaded to Drive.',
        life: 2400,
      });
    }
  }

  async onRestoreFromDrive(): Promise<void> {
    const ok = await this.drive.restoreFromDrive();
    if (ok) {
      this.messageService.add({
        severity: 'success',
        summary: 'Restored from Google Drive',
        detail: 'Local workspace replaced with the Drive snapshot.',
        life: 2600,
      });
    }
  }

  async onToggleAutoSync(checked: boolean): Promise<void> {
    await this.drive.saveSettings(this.clientIdInput || this.drive.clientId(), this.clientSecretInput, checked);
    if (checked && this.drive.connected()) {
      void this.onSmartSync();
    }
  }

  formatTimestamp(value?: number | string | null): string {
    if (!value) return 'Never';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return 'Unknown';
    return d.toLocaleString();
  }
}

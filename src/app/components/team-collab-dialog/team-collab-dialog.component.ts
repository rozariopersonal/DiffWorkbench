import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { MessageService } from 'primeng/api';
import { SharedWorkspaceMeta } from '../../models/editor.models';
import { AppStateService } from '../../services/app-state.service';
import { FirebaseCollabService } from '../../services/firebase-collab.service';

@Component({
  selector: 'app-team-collab-dialog',
  standalone: true,
  imports: [FormsModule, DialogModule, ButtonModule, InputTextModule],
  templateUrl: './team-collab-dialog.component.html',
  styleUrl: './team-collab-dialog.component.scss',
})
export class TeamCollabDialogComponent {
  readonly state = inject(AppStateService);
  readonly collab = inject(FirebaseCollabService);
  private readonly messageService = inject(MessageService);

  readonly authMode = signal<'signin' | 'signup'>('signin');
  emailInput = '';
  passwordInput = '';
  displayNameInput = '';
  joinCodeInput = '';
  inviteEmailInput = '';

  readonly localOnlyWorkspaces = computed(() =>
    this.state.workspaces().filter((ws) => !ws.isShared)
  );

  get visible(): boolean {
    return this.collab.dialogOpen();
  }

  set visible(value: boolean) {
    if (value) this.collab.openDialog();
    else this.collab.closeDialog();
  }

  async onGoogleSignIn(): Promise<void> {
    const ok = await this.collab.signInWithGoogle();
    if (ok) {
      this.messageService.add({
        severity: 'success',
        summary: 'Signed In',
        detail: 'Connected to DiffWorkbench Team Cloud.',
        life: 2000,
      });
    }
  }

  async onEmailAuth(): Promise<void> {
    const ok =
      this.authMode() === 'signin'
        ? await this.collab.signInWithEmail(this.emailInput, this.passwordInput)
        : await this.collab.signUpWithEmail(
            this.emailInput,
            this.passwordInput,
            this.displayNameInput
          );
    if (ok) {
      this.passwordInput = '';
      this.messageService.add({
        severity: 'success',
        summary: this.authMode() === 'signin' ? 'Signed In' : 'Account Created',
        detail: 'Connected to DiffWorkbench Team Cloud.',
        life: 2000,
      });
    }
  }

  async onSignOut(): Promise<void> {
    await this.collab.signOut();
  }

  async onShareWorkspace(wsId: string): Promise<void> {
    const ws = this.state.workspaces().find((w) => w.id === wsId);
    if (!ws) return;
    const code = await this.collab.shareLocalWorkspace(ws);
    if (code) {
      this.copyText(code);
      this.messageService.add({
        severity: 'success',
        summary: 'Workspace Shared',
        detail: `Invite code ${code} copied to clipboard.`,
        life: 3000,
      });
    }
  }

  async onJoinByCode(): Promise<void> {
    const ok = await this.collab.joinWorkspaceByCode(this.joinCodeInput);
    if (ok) {
      this.joinCodeInput = '';
      this.messageService.add({
        severity: 'success',
        summary: 'Joined Workspace',
        detail: 'Shared workspace loaded into Explorer.',
        life: 2500,
      });
    }
  }

  async onInviteEmail(wsId: string): Promise<void> {
    const ok = await this.collab.inviteMemberByEmail(wsId, this.inviteEmailInput);
    if (ok) {
      this.inviteEmailInput = '';
      this.messageService.add({
        severity: 'success',
        summary: 'Invite Added',
        detail: 'Teammate can sign in with that email to access the workspace.',
        life: 2500,
      });
    }
  }

  async onRegenerateCode(ws: SharedWorkspaceMeta): Promise<void> {
    const next = await this.collab.regenerateInviteCode(ws);
    if (next) {
      this.copyText(next);
      this.messageService.add({
        severity: 'info',
        summary: 'Invite Code Updated',
        detail: `New code ${next} copied to clipboard.`,
        life: 2500,
      });
    }
  }

  async onLeave(wsId: string): Promise<void> {
    const ok = await this.collab.leaveWorkspace(wsId);
    if (ok) {
      this.messageService.add({
        severity: 'info',
        summary: 'Left Workspace',
        detail: 'You were removed from the shared workspace.',
        life: 2000,
      });
    }
  }

  copyCode(code: string): void {
    this.copyText(code);
    this.messageService.add({
      severity: 'success',
      summary: 'Copied Invite Code',
      detail: code,
      life: 1500,
    });
  }

  isOwner(ws: SharedWorkspaceMeta): boolean {
    return ws.ownerUid === this.collab.currentUser()?.uid;
  }

  memberList(ws: SharedWorkspaceMeta) {
    return Object.values(ws.members ?? {});
  }

  private copyText(text: string): void {
    navigator.clipboard?.writeText(text).catch(() => {});
  }
}

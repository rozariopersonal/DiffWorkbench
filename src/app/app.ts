import { Component, ElementRef, HostListener, OnDestroy, ViewChild, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ToastModule } from 'primeng/toast';
import { DialogModule } from 'primeng/dialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { RadioButtonModule } from 'primeng/radiobutton';
import { SplitterModule } from 'primeng/splitter';
import { MessageService } from 'primeng/api';
import { TopbarComponent } from './components/topbar/topbar.component';
import { SidebarComponent } from './components/sidebar/sidebar.component';
import { WorkbenchComponent } from './components/workbench/workbench.component';
import { TeamCollabDialogComponent } from './components/team-collab-dialog/team-collab-dialog.component';
import { getPageStatusMeta, PageStatus } from './models/editor.models';
import { AppStateService } from './services/app-state.service';
import { DocxCodecService } from './services/docx-codec.service';
import { FirebaseCollabService } from './services/firebase-collab.service';
import { MarkdownCodecService } from './services/markdown-codec.service';
import { UpdateService } from './services/update.service';

export interface PaletteEntry {
  id: string;
  kind: 'command' | 'page';
  label: string;
  detail: string;
  icon: string;
  badge?: string;
  badgeClass?: string;
  action: () => void;
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    FormsModule,
    ToastModule,
    DialogModule,
    ButtonModule,
    InputTextModule,
    SelectModule,
    RadioButtonModule,
    SplitterModule,
    TopbarComponent,
    SidebarComponent,
    WorkbenchComponent,
    TeamCollabDialogComponent,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnDestroy {
  readonly state = inject(AppStateService);
  readonly collab = inject(FirebaseCollabService);
  readonly updates = inject(UpdateService);
  private readonly docxCodec = inject(DocxCodecService);
  private readonly markdownCodec = inject(MarkdownCodecService);
  private readonly messageService = inject(MessageService);

  @ViewChild('backupFileInput') backupFileInput?: ElementRef<HTMLInputElement>;

  readonly paletteQuery = signal<string>('');

  private readonly onWheelZoom = (event: WheelEvent): void => {
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    if (event.deltaY < 0) {
      this.state.zoomIn();
    } else if (event.deltaY > 0) {
      this.state.zoomOut();
    }
  };

  constructor() {
    void this.updates.checkOnStartupIfDue();
    window.addEventListener('wheel', this.onWheelZoom, { passive: false });
    effect(() => {
      if (this.state.commandPaletteOpen()) {
        this.paletteQuery.set('');
      }
    });
  }

  ngOnDestroy(): void {
    window.removeEventListener('wheel', this.onWheelZoom);
  }

  @HostListener('window:keydown', ['$event'])
  onZoomKeydown(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key;
    const code = event.code;
    if (key === '+' || key === '=' || code === 'Equal' || code === 'NumpadAdd') {
      event.preventDefault();
      this.state.zoomIn();
    } else if (key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract') {
      event.preventDefault();
      this.state.zoomOut();
    } else if (key === '0' || code === 'Digit0' || code === 'Numpad0') {
      event.preventDefault();
      this.state.resetZoom();
    }
  }

  get updateDialogVisible(): boolean {
    return this.updates.dialogOpen();
  }

  set updateDialogVisible(value: boolean) {
    if (value) this.updates.openDialog();
    else this.updates.closeDialog();
  }

  get paletteVisible(): boolean {
    return this.state.commandPaletteOpen();
  }

  set paletteVisible(value: boolean) {
    if (value) this.state.openCommandPalette();
    else this.state.closeCommandPalette();
  }

  readonly activeStatusLabel = computed(() =>
    getPageStatusMeta(this.state.activePage()?.status).label
  );

  readonly activePageWordCount = computed(() => {
    const html = this.state.activePage()?.sourceHtml ?? '';
    const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').trim();
    return text ? text.split(/\s+/).filter(Boolean).length : 0;
  });

  readonly paletteResults = computed<PaletteEntry[]>(() => {
    const q = this.paletteQuery().trim().toLowerCase();
    const activePage = this.state.activePage();
    const entries: PaletteEntry[] = [];

    if (activePage) {
      const setStatus = (status: PageStatus, label: string, icon: string) => ({
        id: `cmd-status-${status}`,
        kind: 'command' as const,
        label,
        detail: `Set active page "${activePage.title}" status`,
        icon,
        action: () => this.state.setActivePageStatus(status),
      });

      entries.push(
        setStatus('complete', 'Mark Page Complete', 'pi pi-check-circle'),
        setStatus('in_progress', 'Mark Page In Progress', 'pi pi-pencil'),
        setStatus('pending', 'Mark Page Pending', 'pi pi-clock'),
        {
          id: 'cmd-next-pending',
          kind: 'command',
          label: 'Jump to Next Pending / In Progress Page',
          detail: 'Find the next unfinished page in the active project',
          icon: 'pi pi-forward',
          action: () => {
            if (!this.state.goToNextPendingPage()) {
              this.messageService.add({
                severity: 'success',
                summary: 'All Pages Complete',
                detail: 'No remaining pending or in-progress pages in this project.',
                life: 2000,
              });
            }
          },
        },
        {
          id: 'cmd-copy-prompt',
          kind: 'command',
          label: 'Copy Source LLM Proofreading Prompt',
          detail: 'Copies proofreading instructions + source Markdown for LLM',
          icon: 'pi pi-copy',
          action: () => {
            const md = this.markdownCodec.htmlToMarkdown(activePage.sourceHtml);
            const prompt = this.markdownCodec.buildProofreadingPrompt(md, activePage.title);
            navigator.clipboard?.writeText(prompt).catch(() => {});
            this.messageService.add({
              severity: 'success',
              summary: 'Copied LLM Prompt & Source',
              detail: 'Proofreading prompt and Markdown copied.',
              life: 2000,
            });
          },
        },
        {
          id: 'cmd-accept-all',
          kind: 'command',
          label: 'Accept All Diffs on Active Page',
          detail: 'Accept all pending changes in Diff Review',
          icon: 'pi pi-check',
          action: () => this.state.setAllHunksStatus('accepted'),
        },
        {
          id: 'cmd-reject-all',
          kind: 'command',
          label: 'Reject All Diffs on Active Page',
          detail: 'Revert all changes to original source text',
          icon: 'pi pi-times',
          action: () => this.state.setAllHunksStatus('rejected'),
        }
      );
    }

    entries.push(
      {
        id: 'cmd-team-collab',
        kind: 'command',
        label: this.collab.isSignedIn() ? 'Manage Team Collaboration' : 'Sign In for Team Collaboration',
        detail: 'Share workspaces, invite by email or code, and lock pages exclusively',
        icon: 'pi pi-users',
        action: () => this.collab.openDialog(),
      },
      {
        id: 'cmd-backup-export',
        kind: 'command',
        label: 'Export Local Backup (.json)',
        detail: 'Download a full snapshot of all workspaces and pages',
        icon: 'pi pi-save',
        action: () => this.onExportLocalBackup(),
      },
      {
        id: 'cmd-backup-restore',
        kind: 'command',
        label: 'Restore Local Backup (.json)',
        detail: 'Load workspaces and pages from a saved JSON backup',
        icon: 'pi pi-folder-open',
        action: () => this.triggerBackupRestore(),
      },
      {
        id: 'cmd-check-updates',
        kind: 'command',
        label: this.updates.updateAvailable()
          ? `Update Available: v${this.updates.latestVersion()}`
          : 'Check for App Updates',
        detail: 'Check GitHub Releases for newer DiffWorkbench installers',
        icon: 'pi pi-refresh',
        action: () => this.updates.openDialog(),
      },
      {
        id: 'cmd-import',
        kind: 'command',
        label: 'Import Markdown (.md) or Word (.docx)',
        detail: 'Split document into workspace pages',
        icon: 'pi pi-upload',
        action: () => this.openImportDialog(),
      },
      {
        id: 'cmd-theme',
        kind: 'command',
        label: this.state.darkMode() ? 'Switch to Light Purple IDE Theme' : 'Switch to Dark Purple IDE Theme',
        detail: 'Toggle appearance theme',
        icon: this.state.darkMode() ? 'pi pi-sun' : 'pi pi-moon',
        action: () => this.state.toggleTheme(),
      },
      {
        id: 'cmd-sidebar',
        kind: 'command',
        label: this.state.sidebarCollapsed() ? 'Show Explorer Sidebar' : 'Hide Explorer Sidebar',
        detail: 'Toggle left workspace explorer (Ctrl+B)',
        icon: 'pi pi-bars',
        action: () => this.state.toggleSidebar(),
      },
      {
        id: 'cmd-zoom-in',
        kind: 'command',
        label: `Zoom In (${this.state.zoomPercent()}%)`,
        detail: 'Increase interface and editor zoom (Ctrl++ / Ctrl+Scroll)',
        icon: 'pi pi-search-plus',
        action: () => this.state.zoomIn(),
      },
      {
        id: 'cmd-zoom-out',
        kind: 'command',
        label: `Zoom Out (${this.state.zoomPercent()}%)`,
        detail: 'Decrease interface and editor zoom (Ctrl+- / Ctrl+Scroll)',
        icon: 'pi pi-search-minus',
        action: () => this.state.zoomOut(),
      },
      {
        id: 'cmd-zoom-reset',
        kind: 'command',
        label: 'Reset Zoom (100%)',
        detail: 'Restore default 100% zoom level (Ctrl+0)',
        icon: 'pi pi-replay',
        action: () => this.state.resetZoom(),
      }
    );

    for (const ws of this.state.workspaces()) {
      for (const proj of ws.projects) {
        for (const pg of proj.pages) {
          const meta = getPageStatusMeta(pg.status);
          entries.push({
            id: `page-${pg.id}`,
            kind: 'page',
            label: pg.title,
            detail: `${ws.name} › ${proj.name} · Page ${pg.pageNumber}`,
            icon: 'pi pi-file',
            badge: meta.label,
            badgeClass: `page-status-${pg.status || 'pending'}`,
            action: () => this.state.selectPage(ws.id, proj.id, pg.id),
          });
        }
      }
    }

    if (!q) {
      return entries.slice(0, 14);
    }
    return entries
      .filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.detail.toLowerCase().includes(q) ||
          (item.badge?.toLowerCase().includes(q) ?? false)
      )
      .slice(0, 20);
  });

  runPaletteEntry(entry: PaletteEntry): void {
    this.state.closeCommandPalette();
    entry.action();
  }

  runFirstPaletteResult(): void {
    const first = this.paletteResults()[0];
    if (first) {
      this.runPaletteEntry(first);
    }
  }

  onCycleActivePageStatus(): void {
    const page = this.state.activePage();
    if (!page) return;
    this.state.cyclePageStatus(page.id);
  }

  onJumpNextPendingPage(): void {
    if (!this.state.goToNextPendingPage()) {
      this.messageService.add({
        severity: 'success',
        summary: 'All Pages Complete',
        detail: 'Every page in the active project is marked Complete.',
        life: 2000,
      });
    }
  }

  onExportLocalBackup(): void {
    const backup = this.state.exportLocalBackupJson();
    const blob = new Blob([backup.content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = backup.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    this.messageService.add({
      severity: 'success',
      summary: 'Backup Saved',
      detail: `Exported "${backup.fileName}".`,
      life: 2200,
    });
  }

  triggerBackupRestore(): void {
    const el = this.backupFileInput?.nativeElement;
    if (!el) return;
    el.value = '';
    el.click();
  }

  async onBackupFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    const res = this.state.importLocalBackupJson(text);
    if (!res.ok) {
      this.messageService.add({
        severity: 'error',
        summary: 'Restore Failed',
        detail: res.error || 'Could not read backup file.',
        life: 3000,
      });
      return;
    }
    this.messageService.add({
      severity: 'success',
      summary: 'Backup Restored',
      detail: `Loaded ${res.workspaces} workspace(s) and ${res.pages} page(s).`,
      life: 2500,
    });
  }

  importDialogVisible = false;
  importTargetMode: 'new-workspace' | 'existing-workspace' = 'new-workspace';
  importWorkspaceName = '';
  importExistingWorkspaceId = '';
  importFileName = '';
  importFileBase64 = '';
  importFileText: string | undefined;
  importing = false;

  openImportDialog(): void {
    this.importExistingWorkspaceId = this.state.activeWorkspaceId();
    this.importTargetMode =
      this.state.workspaces().length === 0 ? 'new-workspace' : this.importTargetMode;
    this.importFileName = '';
    this.importFileBase64 = '';
    this.importFileText = undefined;
    this.importWorkspaceName = '';
    this.importDialogVisible = true;
  }

  async onBrowseDocument(): Promise<void> {
    if (window.electronAPI?.isElectron) {
      const picked = await window.electronAPI.openDocumentFile();
      if (picked) {
        this.importFileName = picked.fileName;
        this.importFileBase64 = picked.base64;
        this.importFileText = picked.text;
        if (!this.importWorkspaceName) {
          this.importWorkspaceName = picked.fileName.replace(/\.(md|markdown|docx)$/i, '');
        }
      }
      return;
    }
    const input = document.getElementById('document-file-picker') as HTMLInputElement | null;
    input?.click();
  }

  async onFilePicked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    this.importFileName = file.name;
    this.importFileBase64 = await this.docxCodec.fileToBase64(file);
    this.importFileText = /\.(md|markdown)$/i.test(file.name) ? await file.text() : undefined;
    if (!this.importWorkspaceName) {
      this.importWorkspaceName = file.name.replace(/\.(md|markdown|docx)$/i, '');
    }
    input.value = '';
  }

  async confirmImport(): Promise<void> {
    if ((!this.importFileBase64 && this.importFileText === undefined) || !this.importFileName) {
      return;
    }
    this.importing = true;
    try {
      const pageCount = await this.state.importDocument({
        fileName: this.importFileName,
        base64: this.importFileBase64,
        text: this.importFileText,
        targetMode: this.importTargetMode,
        workspaceName: this.importWorkspaceName,
        existingWorkspaceId: this.importExistingWorkspaceId,
      });
      this.importDialogVisible = false;
      this.messageService.add({
        severity: 'success',
        summary: 'Document Imported',
        detail: `Split "${this.importFileName}" into ${pageCount} page${pageCount === 1 ? '' : 's'}.`,
        life: 2800,
      });
    } catch (err) {
      this.messageService.add({
        severity: 'error',
        summary: 'Import Failed',
        detail: err instanceof Error ? err.message : 'Unable to parse file.',
        life: 3500,
      });
    } finally {
      this.importing = false;
    }
  }
}

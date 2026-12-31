import {
  Component,
  EventEmitter,
  HostListener,
  Output,
  ViewChild,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SplitterModule } from 'primeng/splitter';
import { ButtonModule } from 'primeng/button';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { DialogModule } from 'primeng/dialog';
import { SelectModule } from 'primeng/select';
import { MenuModule } from 'primeng/menu';
import { MenuItem, MessageService } from 'primeng/api';
import { AppStateService } from '../../services/app-state.service';
import { DocxCodecService } from '../../services/docx-codec.service';
import { FirebaseCollabService } from '../../services/firebase-collab.service';
import { MarkdownCodecService } from '../../services/markdown-codec.service';
import {
  DiffHighlightTarget,
  DiffHunk,
  DiffStatus,
  PAGE_STATUS_OPTIONS,
  PageStatus,
  getPageStatusMeta,
} from '../../models/editor.models';
import { MarkdownSurfaceComponent } from '../markdown-surface/markdown-surface.component';

@Component({
  selector: 'app-workbench',
  standalone: true,
  imports: [
    FormsModule,
    SplitterModule,
    ButtonModule,
    TagModule,
    TooltipModule,
    DialogModule,
    SelectModule,
    MenuModule,
    MarkdownSurfaceComponent,
  ],
  templateUrl: './workbench.component.html',
  styleUrl: './workbench.component.scss',
})
export class WorkbenchComponent {
  readonly state = inject(AppStateService);
  readonly collab = inject(FirebaseCollabService);
  private readonly docxCodec = inject(DocxCodecService);
  private readonly markdownCodec = inject(MarkdownCodecService);
  private readonly messageService = inject(MessageService);

  readonly statusOptions = PAGE_STATUS_OPTIONS;
  readonly exportMenuItems: MenuItem[] = [
    {
      label: 'Export Project (.docx)',
      icon: 'pi pi-file-word',
      command: () => void this.onExportProjectDocx(),
    },
    {
      label: 'Export Project (.md)',
      icon: 'pi pi-file-export',
      command: () => this.onExportProjectMarkdown(),
    },
  ];
  readonly isReadOnlyByLock = computed(() => this.collab.lockMode() === 'readonly');
  readonly isActiveWorkspaceOwner = computed(() => {
    const ws = this.state.activeWorkspace();
    const uid = this.collab.currentUser()?.uid;
    return Boolean(ws?.isShared && uid && ws.ownerUid === uid);
  });

  @Output() importDocumentClick = new EventEmitter<void>();

  @ViewChild('correctedSurface') correctedSurface?: MarkdownSurfaceComponent;
  @ViewChild('sourceSurface') sourceSurface?: MarkdownSurfaceComponent;

  readonly scrollSyncEnabled = signal<boolean>(true);
  readonly diffFilter = signal<'all' | DiffStatus>('all');
  readonly selectedHunkId = signal<string | null>(null);

  pasteDialogVisible = false;
  pasteTarget: 'corrected' | 'source' = 'corrected';
  pasteDraftText = '';

  quickWorkspaceName = '';

  private isSyncingScroll = false;
  private suppressScrollSyncUntil = 0;

  constructor() {
    effect(() => {
      this.state.activePageId();
      this.selectedHunkId.set(null);
    });
  }

  readonly sourceWordCount = computed(() =>
    this.countWordsFromHtml(this.state.activePage()?.sourceHtml ?? '')
  );

  readonly correctedWordCount = computed(() =>
    this.countWordsFromHtml(this.state.activePage()?.correctedHtml ?? '')
  );

  readonly outputWordCount = computed(() =>
    this.countWordsFromHtml(
      this.state.finalOutputHtml().replace(/<del>[\s\S]*?<\/del>/g, ' ')
    )
  );

  readonly visibleHunks = computed(() => {
    const hunks = this.state.activePage()?.hunks ?? [];
    const filter = this.diffFilter();
    if (filter === 'all') return hunks;
    return hunks.filter((h) => h.status === filter);
  });

  readonly selectedHunk = computed<DiffHunk | null>(() => {
    const id = this.selectedHunkId();
    if (!id) return null;
    return this.state.activePage()?.hunks.find((h) => h.id === id) ?? null;
  });

  readonly correctedHighlightTarget = computed<DiffHighlightTarget | null>(() => {
    const h = this.selectedHunk();
    if (!h || h.kind === 'removed-block') return null;
    return {
      blockIndex: h.correctedBlockIndex ?? h.blockIndex,
      start: h.correctedStart ?? -1,
      end: h.correctedEnd ?? -1,
      phrase: h.acceptedFragment,
    };
  });

  readonly sourceHighlightTarget = computed<DiffHighlightTarget | null>(() => {
    const h = this.selectedHunk();
    if (!h || h.kind === 'added-block') return null;
    return {
      blockIndex: h.blockIndex,
      start: h.sourceStart,
      end: h.sourceEnd,
      phrase: h.originalFragment,
    };
  });

  toggleScrollSync(): void {
    this.scrollSyncEnabled.update((v) => !v);
  }

  setFilter(filter: 'all' | DiffStatus): void {
    this.diffFilter.set(filter);
  }

  selectHunk(hunk: DiffHunk): void {
    this.suppressScrollSyncUntil = Date.now() + 450;
    this.selectedHunkId.update((curr) => (curr === hunk.id ? null : hunk.id));
  }

  stepHunk(delta: -1 | 1): void {
    const list = this.visibleHunks();
    if (list.length === 0) return;
    const currentId = this.selectedHunkId();
    const currIdx = currentId ? list.findIndex((h) => h.id === currentId) : -1;
    let nextIdx = currIdx === -1 ? (delta > 0 ? 0 : list.length - 1) : (currIdx + delta + list.length) % list.length;
    const target = list[nextIdx];
    this.suppressScrollSyncUntil = Date.now() + 450;
    this.selectedHunkId.set(target.id);
    requestAnimationFrame(() => {
      document.querySelector(`.diff-card[data-hunk-id="${target.id}"]`)?.scrollIntoView({
        block: 'nearest',
        behavior: 'smooth',
      });
    });
  }

  @HostListener('window:keydown', ['$event'])
  onGlobalKeydown(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.state.toggleCommandPalette();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b' && !event.shiftKey) {
      const target = event.target as HTMLElement | null;
      const insideEditor = target?.closest('.ProseMirror, textarea, input');
      if (!insideEditor) {
        event.preventDefault();
        this.state.toggleSidebar();
        return;
      }
    }
    if (event.altKey && event.key === 'ArrowDown') {
      event.preventDefault();
      this.stepHunk(1);
    } else if (event.altKey && event.key === 'ArrowUp') {
      event.preventDefault();
      this.stepHunk(-1);
    } else if (
      ((event.ctrlKey || event.metaKey) && event.key === 'Enter') ||
      (event.altKey && event.key.toLowerCase() === 'a')
    ) {
      event.preventDefault();
      this.resolveSelectedAndAdvance('accepted');
    } else if (event.altKey && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      this.resolveSelectedAndAdvance('rejected');
    } else if (event.altKey && event.key === 'PageDown') {
      event.preventDefault();
      this.state.goToAdjacentPage(1);
    } else if (event.altKey && event.key === 'PageUp') {
      event.preventDefault();
      this.state.goToAdjacentPage(-1);
    }
  }

  resolveSelectedAndAdvance(status: 'accepted' | 'rejected'): void {
    const hunks = this.state.activePage()?.hunks ?? [];
    if (hunks.length === 0) return;

    const currentId = this.selectedHunkId();
    const target =
      (currentId ? hunks.find((h) => h.id === currentId) : null) ??
      hunks.find((h) => h.status === 'pending') ??
      hunks[0];
    if (!target) return;

    const targetIdx = hunks.findIndex((h) => h.id === target.id);
    const autoCompleted = this.state.setHunkStatus(target.id, status);
    if (autoCompleted) {
      this.selectedHunkId.set(null);
      this.messageService.add({
        severity: 'success',
        summary: 'Page Marked Complete',
        detail: 'All diffs on this page are resolved.',
        life: 2000,
      });
      return;
    }

    const updatedHunks = this.state.activePage()?.hunks ?? [];
    const ordered = [
      ...updatedHunks.slice(targetIdx + 1),
      ...updatedHunks.slice(0, Math.max(0, targetIdx + 1)),
    ];
    const nextPending = ordered.find((h) => h.status === 'pending' && h.id !== target.id);
    if (nextPending) {
      this.suppressScrollSyncUntil = Date.now() + 450;
      this.selectedHunkId.set(nextPending.id);
      requestAnimationFrame(() => {
        document.querySelector(`.diff-card[data-hunk-id="${nextPending.id}"]`)?.scrollIntoView({
          block: 'nearest',
          behavior: 'smooth',
        });
      });
    }
  }

  onCorrectedScroll(): void {
    this.syncScroll('corrected');
  }

  onSourceScroll(): void {
    this.syncScroll('source');
  }

  onCorrectedEdited(html: string): void {
    this.state.updateActivePageCorrected(html);
  }

  onFinalEdited(html: string): void {
    this.state.updateActivePageFinal(html);
  }

  onResetFinalEdits(): void {
    this.state.clearActivePageFinalEdits();
    this.messageService.add({
      severity: 'info',
      summary: 'Final Page Synced',
      detail: 'Restored Final Page from accepted diffs.',
      life: 1800,
    });
  }

  onForceUnlockActivePage(): void {
    const ws = this.state.activeWorkspace();
    const proj = this.state.activeProject();
    const page = this.state.activePage();
    if (!ws || !proj || !page) return;
    void this.collab.forceUnlockPage(ws.id, proj.id, page.id);
  }

  onPageStatusChange(status: PageStatus): void {
    this.state.setActivePageStatus(status);
    const meta = getPageStatusMeta(status);
    this.messageService.add({
      severity: status === 'complete' ? 'success' : status === 'in_progress' ? 'warn' : 'info',
      summary: 'Page Status Updated',
      detail: `Marked as ${meta.label}`,
      life: 1800,
    });
  }

  onRejectAll(): void {
    if (this.isReadOnlyByLock()) return;
    const autoCompleted = this.state.setAllHunksStatus('rejected');
    this.messageService.add({
      severity: 'info',
      summary: autoCompleted ? 'Rejected All · Page Complete' : 'Rejected All',
      detail: 'All changes reverted to original text.',
      life: 2200,
    });
  }

  onAcceptAll(): void {
    if (this.isReadOnlyByLock()) return;
    const autoCompleted = this.state.setAllHunksStatus('accepted');
    this.messageService.add({
      severity: 'success',
      summary: autoCompleted ? 'Accepted All · Page Complete' : 'Accepted All',
      detail: 'All changes applied to Final Page.',
      life: 2200,
    });
  }

  onAcceptHunk(hunkId: string, event: Event): void {
    event.stopPropagation();
    if (this.isReadOnlyByLock()) return;
    const autoCompleted = this.state.setHunkStatus(hunkId, 'accepted');
    if (autoCompleted) {
      this.messageService.add({
        severity: 'success',
        summary: 'Page Marked Complete',
        detail: 'All diffs on this page are resolved.',
        life: 2000,
      });
    }
  }

  onRejectHunk(hunkId: string, event: Event): void {
    event.stopPropagation();
    const autoCompleted = this.state.setHunkStatus(hunkId, 'rejected');
    if (autoCompleted) {
      this.messageService.add({
        severity: 'success',
        summary: 'Page Marked Complete',
        detail: 'All diffs on this page are resolved.',
        life: 2000,
      });
    }
  }

  onResetHunk(hunkId: string, event: Event): void {
    event.stopPropagation();
    this.state.setHunkStatus(hunkId, 'pending');
  }

  openPasteDialog(target: 'corrected' | 'source'): void {
    const page = this.state.activePage();
    if (!page) return;
    this.pasteTarget = target;
    const html = target === 'corrected' ? page.correctedHtml : page.sourceHtml;
    this.pasteDraftText = this.markdownCodec.htmlToMarkdown(html);
    this.pasteDialogVisible = true;
  }

  applyPastedText(): void {
    const cleaned = this.markdownCodec.unwrapMarkdownFence(this.pasteDraftText);
    const html = this.markdownCodec.markdownToHtml(cleaned);
    if (this.pasteTarget === 'corrected') {
      this.state.updateActivePageCorrected(html);
    } else {
      this.state.updateActivePageSource(html);
    }
    this.pasteDialogVisible = false;
    this.messageService.add({
      severity: 'success',
      summary: this.pasteTarget === 'corrected' ? 'Corrected Text Updated' : 'Source Text Updated',
      detail: 'Rendered live Markdown and recomputed diffs.',
      life: 2000,
    });
  }

  onExportPageMarkdown(): void {
    const exported = this.state.exportActivePageMarkdown();
    if (!exported) return;
    const blob = new Blob([exported.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = exported.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    this.messageService.add({
      severity: 'success',
      summary: 'Exported Page .md',
      detail: `Saved "${exported.fileName}".`,
      life: 2000,
    });
  }

  onExportProjectMarkdown(): void {
    const exported = this.state.exportActiveProjectMarkdown();
    if (!exported) return;
    const blob = new Blob([exported.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = exported.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    this.messageService.add({
      severity: 'success',
      summary: 'Exported Project .md',
      detail: `Downloaded "${exported.fileName}".`,
      life: 2400,
    });
  }

  async onExportProjectDocx(): Promise<void> {
    try {
      const exported = await this.state.exportActiveProjectDocx();
      if (!exported) return;

      if (window.electronAPI?.isElectron) {
        const res = await window.electronAPI.saveDocxFile(exported.fileName, exported.base64);
        if (res) {
          this.messageService.add({
            severity: 'success',
            summary: 'Exported .docx',
            detail: `Saved to ${res.filePath}`,
            life: 3000,
          });
        }
        return;
      }

      const blob = this.docxCodec.base64ToBlob(exported.base64);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = exported.fileName;
      anchor.click();
      URL.revokeObjectURL(url);

      this.messageService.add({
        severity: 'success',
        summary: 'Exported .docx',
        detail: `Downloaded "${exported.fileName}" with preserved formatting.`,
        life: 2600,
      });
    } catch (err) {
      this.messageService.add({
        severity: 'error',
        summary: 'Export Failed',
        detail: err instanceof Error ? err.message : 'Could not export .docx file.',
        life: 3200,
      });
    }
  }

  createQuickWorkspace(): void {
    const name = this.quickWorkspaceName.trim() || 'My Workspace';
    this.state.addWorkspace(name);
    this.quickWorkspaceName = '';
  }

  onCopyCorrected(): void {
    const html = this.state.activePage()?.correctedHtml ?? '';
    this.copyHtmlAsMarkdown(html, 'Corrected text');
  }

  onCopySource(): void {
    const page = this.state.activePage();
    if (!page) return;
    const sourceMarkdown = this.markdownCodec.htmlToMarkdown(page.sourceHtml);
    const promptText = this.markdownCodec.buildProofreadingPrompt(sourceMarkdown, page.title);
    this.copyTextToClipboard(promptText);
    this.messageService.add({
      severity: 'success',
      summary: 'Copied LLM Prompt & Source',
      detail: 'Proofreading prompt and page Markdown copied to clipboard.',
      life: 2200,
    });
  }

  onCopyOutput(): void {
    const cleanHtml = this.state.finalOutputHtml().replace(/<del>[\s\S]*?<\/del>/g, '');
    this.copyHtmlAsMarkdown(cleanHtml, 'Final page');
  }

  private copyHtmlAsMarkdown(html: string, label: string): void {
    const md = this.markdownCodec.htmlToMarkdown(html);
    this.copyTextToClipboard(md);
    this.messageService.add({
      severity: 'success',
      summary: 'Copied Markdown',
      detail: `${label} copied to clipboard.`,
      life: 1800,
    });
  }

  private copyTextToClipboard(text: string): void {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => this.fallbackCopyText(text));
      return;
    }
    this.fallbackCopyText(text);
  }

  private fallbackCopyText(text: string): void {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    } catch {
      // Ignore clipboard fallback failures in restricted contexts
    }
  }

  statusLabel(status: DiffStatus): string {
    if (status === 'accepted') return 'Accepted';
    if (status === 'rejected') return 'Rejected';
    return 'Pending';
  }

  statusSeverity(status: DiffStatus): 'success' | 'danger' | 'warn' {
    if (status === 'accepted') return 'success';
    if (status === 'rejected') return 'danger';
    return 'warn';
  }

  private syncScroll(origin: 'corrected' | 'source'): void {
    if (!this.scrollSyncEnabled() || this.isSyncingScroll) return;
    if (Date.now() < this.suppressScrollSyncUntil) return;

    const fromEl =
      origin === 'corrected'
        ? this.correctedSurface?.getScrollElement()
        : this.sourceSurface?.getScrollElement();
    const toEl =
      origin === 'corrected'
        ? this.sourceSurface?.getScrollElement()
        : this.correctedSurface?.getScrollElement();

    if (!fromEl || !toEl) return;

    const maxFrom = fromEl.scrollHeight - fromEl.clientHeight;
    const maxTo = toEl.scrollHeight - toEl.clientHeight;
    if (maxFrom <= 0 || maxTo <= 0) return;

    this.isSyncingScroll = true;
    const ratio = fromEl.scrollTop / maxFrom;
    toEl.scrollTop = ratio * maxTo;

    requestAnimationFrame(() => {
      this.isSyncingScroll = false;
    });
  }

  private countWordsFromHtml(html: string): number {
    const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').trim();
    if (!text) return 0;
    return text.split(/\s+/).filter(Boolean).length;
  }
}

import {
  Component,
  EventEmitter,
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
import { MessageService } from 'primeng/api';
import { AppStateService } from '../../services/app-state.service';
import { MarkdownCodecService } from '../../services/markdown-codec.service';
import { DiffHighlightTarget, DiffHunk, DiffStatus } from '../../models/editor.models';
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
    MarkdownSurfaceComponent,
  ],
  templateUrl: './workbench.component.html',
  styleUrl: './workbench.component.scss',
})
export class WorkbenchComponent {
  readonly state = inject(AppStateService);
  private readonly markdownCodec = inject(MarkdownCodecService);
  private readonly messageService = inject(MessageService);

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

  onAcceptHunk(hunkId: string, event: Event): void {
    event.stopPropagation();
    this.state.setHunkStatus(hunkId, 'accepted');
  }

  onRejectHunk(hunkId: string, event: Event): void {
    event.stopPropagation();
    this.state.setHunkStatus(hunkId, 'rejected');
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
    const html = this.markdownCodec.markdownToHtml(this.pasteDraftText);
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

import {
  Component,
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
import { DiffHighlightTarget, DiffHunk, DiffStatus } from '../../models/editor.models';
import { DocxSurfaceComponent } from '../docx-surface/docx-surface.component';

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
    DocxSurfaceComponent,
  ],
  templateUrl: './workbench.component.html',
  styleUrl: './workbench.component.scss',
})
export class WorkbenchComponent {
  readonly state = inject(AppStateService);
  private readonly messageService = inject(MessageService);

  @ViewChild('correctedSurface') correctedSurface?: DocxSurfaceComponent;
  @ViewChild('sourceSurface') sourceSurface?: DocxSurfaceComponent;

  readonly scrollSyncEnabled = signal<boolean>(true);
  readonly diffFilter = signal<'all' | DiffStatus>('all');
  readonly selectedHunkId = signal<string | null>(null);

  // Paste / Edit modal for Corrected or Source text
  pasteDialogVisible = false;
  pasteTarget: 'corrected' | 'source' = 'corrected';
  pasteDraftText = '';

  private isSyncingScroll = false;
  private suppressScrollSyncUntil = 0;

  constructor() {
    // Clear selected diff highlight when switching pages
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
    this.pasteDraftText = this.htmlToPlainParagraphs(html);
    this.pasteDialogVisible = true;
  }

  applyPastedText(): void {
    const html = this.plainTextToHtml(this.pasteDraftText);
    if (this.pasteTarget === 'corrected') {
      this.state.updateActivePageCorrected(html);
    } else {
      this.state.updateActivePageSource(html);
    }
    this.pasteDialogVisible = false;
    this.messageService.add({
      severity: 'success',
      summary: this.pasteTarget === 'corrected' ? 'Corrected Text Updated' : 'Source Text Updated',
      detail: 'Re-rendered .docx preview surface.',
      life: 2000,
    });
  }

  onCopyOutput(): void {
    const div = document.createElement('div');
    div.innerHTML = this.state.finalOutputHtml().replace(/<del>[\s\S]*?<\/del>/g, '');
    const plain = (div.textContent || div.innerText || '').replace(/\s+/g, ' ').trim();
    navigator.clipboard?.writeText(plain).catch(() => {});
    this.messageService.add({
      severity: 'success',
      summary: 'Copied',
      detail: 'Final formatted page text copied to clipboard.',
      life: 1800,
    });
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

  private htmlToPlainParagraphs(html: string): string {
    const div = document.createElement('div');
    div.innerHTML = html;
    return Array.from(div.querySelectorAll('h1, h2, h3, p, li'))
      .map((el) => el.textContent?.trim() ?? '')
      .filter(Boolean)
      .join('\n\n');
  }

  private plainTextToHtml(text: string): string {
    const blocks = text
      .split(/\n{2,}/)
      .map((chunk) => chunk.trim())
      .filter(Boolean);
    if (blocks.length === 0) return '<p></p>';
    return blocks
      .map((block, index) => {
        const safe = block
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        return index === 0 && block.length < 70 ? `<h2>${safe}</h2>` : `<p>${safe}</p>`;
      })
      .join('');
  }
}

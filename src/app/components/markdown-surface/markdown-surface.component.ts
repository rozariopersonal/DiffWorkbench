import {
  AfterViewInit,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DialogModule } from 'primeng/dialog';
import { Editor, Extension, Mark } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { DiffHighlightTarget } from '../../models/editor.models';
import { MarkdownCodecService } from '../../services/markdown-codec.service';

interface HighlightPluginState {
  target: DiffHighlightTarget | null;
  kind: 'source' | 'corrected' | 'final';
}

interface FindMatchRange {
  from: number;
  to: number;
}

interface FindPluginState {
  matches: FindMatchRange[];
  activeIndex: number;
}

const HIGHLIGHT_PLUGIN_KEY = new PluginKey<HighlightPluginState>('inPlaceDiffHighlight');
const FIND_PLUGIN_KEY = new PluginKey<FindPluginState>('surfaceFindHighlight');

function collectPmTextMatches(
  doc: Parameters<typeof DecorationSet.create>[0],
  query: string,
  caseSensitive: boolean
): FindMatchRange[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: FindMatchRange[] = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;

    let runText = '';
    let runStartPm = 0;

    const flushRun = () => {
      if (!runText) return;
      const haystack = caseSensitive ? runText : runText.toLowerCase();
      let idx = haystack.indexOf(needle);
      while (idx !== -1) {
        matches.push({
          from: runStartPm + idx,
          to: runStartPm + idx + query.length,
        });
        idx = haystack.indexOf(needle, idx + Math.max(1, needle.length));
      }
      runText = '';
    };

    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        if (!runText) {
          runStartPm = pos + 1 + offset;
        }
        runText += child.text;
      } else {
        flushRun();
      }
    });
    flushRun();

    return false;
  });

  return matches;
}

function buildFindDecorations(
  doc: Parameters<typeof DecorationSet.create>[0],
  state: FindPluginState
): DecorationSet {
  if (!state.matches.length) {
    return DecorationSet.empty;
  }
  const decorations = state.matches.map((m, idx) =>
    Decoration.inline(m.from, m.to, {
      class: idx === state.activeIndex ? 'md-find-match md-find-active' : 'md-find-match',
    })
  );
  return DecorationSet.create(doc, decorations);
}

const DiffDelMark = Mark.create({
  name: 'diffDel',
  priority: 1000,
  inclusive: false,
  parseHTML() {
    return [{ tag: 'del', priority: 1000 }];
  },
  renderHTML() {
    return ['del', { class: 'md-diff-del' }, 0];
  },
});

const DiffInsMark = Mark.create({
  name: 'diffIns',
  priority: 1000,
  inclusive: false,
  parseHTML() {
    return [{ tag: 'ins', priority: 1000 }];
  },
  renderHTML() {
    return ['ins', { class: 'md-diff-ins' }, 0];
  },
});

function buildHighlightDecorations(
  doc: Parameters<typeof DecorationSet.create>[0],
  state: HighlightPluginState
): DecorationSet {
  const target = state.target;
  const phrase = target?.phrase?.trim();
  if (!target || !phrase) {
    return DecorationSet.empty;
  }

  const blocks: Array<{ pos: number; text: string }> = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      const text = node.textContent ?? '';
      if (text.trim().length > 0) {
        blocks.push({ pos, text });
      }
      return false;
    }
    return true;
  });

  const findMatchInBlock = (
    block: { pos: number; text: string },
    desiredStart: number
  ): { from: number; to: number } | null => {
    const fullText = block.text;
    if (
      desiredStart >= 0 &&
      target.end > desiredStart &&
      target.end <= fullText.length &&
      fullText.slice(desiredStart, target.end).toLowerCase() === target.phrase.toLowerCase()
    ) {
      return {
        from: block.pos + 1 + desiredStart,
        to: block.pos + 1 + target.end,
      };
    }

    const lowerText = fullText.toLowerCase();
    const lowerSearch = phrase.toLowerCase();
    const occurrences: number[] = [];
    let idx = lowerText.indexOf(lowerSearch);
    while (idx !== -1) {
      occurrences.push(idx);
      idx = lowerText.indexOf(lowerSearch, idx + 1);
    }
    if (occurrences.length === 0) return null;

    if (desiredStart >= 0) {
      occurrences.sort((a, b) => Math.abs(a - desiredStart) - Math.abs(b - desiredStart));
    }
    const start = occurrences[0];
    return {
      from: block.pos + 1 + start,
      to: block.pos + 1 + start + phrase.length,
    };
  };

  let match: { from: number; to: number } | null = null;
  if (target.blockIndex >= 0 && target.blockIndex < blocks.length) {
    match = findMatchInBlock(blocks[target.blockIndex], target.start);
  }
  if (!match) {
    for (const block of blocks) {
      match = findMatchInBlock(block, -1);
      if (match) break;
    }
  }

  if (!match) {
    return DecorationSet.empty;
  }

  return DecorationSet.create(doc, [
    Decoration.inline(match.from, match.to, {
      class: `md-inplace-mark md-inplace-${state.kind}`,
    }),
  ]);
}

@Component({
  selector: 'app-markdown-surface',
  standalone: true,
  imports: [FormsModule, DialogModule],
  templateUrl: './markdown-surface.component.html',
  styleUrl: './markdown-surface.component.scss',
})
export class MarkdownSurfaceComponent implements AfterViewInit, OnChanges, OnDestroy {
  private readonly markdownCodec = inject(MarkdownCodecService);

  @Input({ required: true }) htmlContent = '';
  @Input() highlightTarget: DiffHighlightTarget | null = null;
  @Input() highlightKind: 'source' | 'corrected' | 'final' = 'source';
  @Input() editable = false;
  @Input() showToolbar = true;
  @Input() surfaceLabel = '';

  @Output() viewportScroll = new EventEmitter<Event>();
  @Output() htmlEdited = new EventEmitter<string>();

  @ViewChild('scrollViewport', { static: true })
  scrollViewportRef!: ElementRef<HTMLDivElement>;

  @ViewChild('editorHost', { static: true })
  editorHostRef!: ElementRef<HTMLDivElement>;

  @ViewChild('findInput')
  findInputRef?: ElementRef<HTMLInputElement>;

  @ViewChild('replaceInput')
  replaceInputRef?: ElementRef<HTMLInputElement>;

  @ViewChild('rawTextarea')
  rawTextareaRef?: ElementRef<HTMLTextAreaElement>;

  readonly focused = signal<boolean>(false);
  readonly rawMode = signal<boolean>(false);
  readonly findOpen = signal<boolean>(false);
  readonly findQuery = signal<string>('');
  readonly replaceQuery = signal<string>('');
  readonly caseSensitive = signal<boolean>(false);
  readonly matchCount = signal<number>(0);
  readonly activeMatchIndex = signal<number>(-1);
  rawMarkdownDraft = '';

  private editor: Editor | null = null;
  private skipNextContentSync = false;
  private lastEmittedHtml: string | null = null;
  private inputDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private liveMatches: FindMatchRange[] = [];

  @HostListener('keydown', ['$event'])
  onHostKeydown(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && key === 'f') {
      event.preventDefault();
      event.stopPropagation();
      this.openFind(false);
    } else if ((event.ctrlKey || event.metaKey) && key === 'h' && this.editable) {
      event.preventDefault();
      event.stopPropagation();
      this.openFind(true);
    } else if (event.key === 'Escape' && this.findOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.closeFind();
    }
  }

  ngAfterViewInit(): void {
    this.initTipTap();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!this.editor) return;

    if (changes['htmlContent']) {
      if (this.skipNextContentSync && this.htmlContent === this.lastEmittedHtml) {
        this.skipNextContentSync = false;
      } else {
        this.skipNextContentSync = false;
        this.editor.commands.setContent(this.htmlContent || '<p></p>', { emitUpdate: false });
        if (this.rawMode()) {
          this.rawMarkdownDraft = this.markdownCodec.htmlToMarkdown(this.htmlContent);
        }
      }
      this.pushHighlightMeta();
      if (this.findOpen()) {
        this.refreshFindMatches(false);
      }
    } else if (changes['highlightTarget'] || changes['highlightKind']) {
      this.pushHighlightMeta();
    }

    if (changes['editable']) {
      this.editor.setEditable(this.editable);
      if (!this.editable) {
        this.replaceQuery.set('');
      }
    }
  }

  ngOnDestroy(): void {
    if (this.inputDebounceTimer) {
      clearTimeout(this.inputDebounceTimer);
    }
    this.editor?.destroy();
    this.editor = null;
  }

  getScrollElement(): HTMLElement {
    return this.scrollViewportRef.nativeElement;
  }

  onScroll(event: Event): void {
    this.viewportScroll.emit(event);
  }

  toggleRawMode(): void {
    if (!this.rawMode()) {
      const currentHtml = this.editor ? this.editor.getHTML() : this.htmlContent;
      this.rawMarkdownDraft = this.markdownCodec.htmlToMarkdown(currentHtml);
      this.rawMode.set(true);
    } else {
      if (this.editable) {
        const html = this.markdownCodec.markdownToHtml(this.rawMarkdownDraft);
        this.applyExternalHtmlEdit(html);
      }
      this.rawMode.set(false);
    }
    if (this.findOpen()) {
      requestAnimationFrame(() => this.refreshFindMatches(false));
    }
  }

  get findDialogTitle(): string {
    const base = this.editable ? 'Find & Replace' : 'Find';
    return this.surfaceLabel ? `${base} — ${this.surfaceLabel}` : base;
  }

  onFindDialogVisibleChange(visible: boolean): void {
    if (!visible) {
      this.closeFind();
    }
  }

  toggleFindBar(): void {
    if (this.findOpen()) {
      this.closeFind();
    } else {
      this.openFind(false);
    }
  }

  openFind(focusReplace: boolean): void {
    this.findOpen.set(true);
    this.refreshFindMatches(false);
    requestAnimationFrame(() => {
      if (focusReplace && this.editable) {
        this.replaceInputRef?.nativeElement.focus();
        this.replaceInputRef?.nativeElement.select();
      } else {
        this.findInputRef?.nativeElement.focus();
        this.findInputRef?.nativeElement.select();
      }
    });
  }

  closeFind(): void {
    this.findOpen.set(false);
    this.liveMatches = [];
    this.matchCount.set(0);
    this.activeMatchIndex.set(-1);
    this.pushFindMeta([], -1, false);
  }

  onFindQueryChange(value: string): void {
    this.findQuery.set(value);
    this.refreshFindMatches(true);
  }

  onFindEnter(event: Event): void {
    event.preventDefault();
    const kb = event as KeyboardEvent;
    this.stepFindMatch(kb.shiftKey ? -1 : 1);
  }

  toggleCaseSensitive(): void {
    this.caseSensitive.update((v) => !v);
    this.refreshFindMatches(true);
  }

  stepFindMatch(delta: -1 | 1): void {
    const count = this.matchCount();
    if (count === 0) return;
    const curr = this.activeMatchIndex();
    const next = curr < 0 ? (delta > 0 ? 0 : count - 1) : (curr + delta + count) % count;
    this.activeMatchIndex.set(next);
    this.syncFindSelection(true);
  }

  replaceCurrentMatch(): boolean {
    if (!this.editable) return false;
    const query = this.findQuery();
    if (!query || this.liveMatches.length === 0) return false;

    const idx = Math.max(0, Math.min(this.activeMatchIndex(), this.liveMatches.length - 1));
    const match = this.liveMatches[idx];
    const replacement = this.replaceQuery();

    if (this.rawMode()) {
      const nextMd =
        this.rawMarkdownDraft.slice(0, match.from) +
        replacement +
        this.rawMarkdownDraft.slice(match.to);
      this.rawMarkdownDraft = nextMd;
      const html = this.markdownCodec.markdownToHtml(nextMd);
      this.applyExternalHtmlEdit(html);
      this.refreshFindMatches(false, idx);
      return true;
    }

    if (!this.editor) return false;
    const tr = this.editor.state.tr;
    if (replacement) {
      tr.insertText(replacement, match.from, match.to);
    } else {
      tr.delete(match.from, match.to);
    }
    this.editor.view.dispatch(tr);
    this.flushPendingEdit();
    this.refreshFindMatches(true, idx);
    return true;
  }

  replaceAllMatches(): number {
    if (!this.editable) return 0;
    const query = this.findQuery();
    if (!query) return 0;
    this.refreshFindMatches(false);
    const total = this.liveMatches.length;
    if (total === 0) return 0;

    const replacement = this.replaceQuery();

    if (this.rawMode()) {
      let nextMd = this.rawMarkdownDraft;
      for (let i = total - 1; i >= 0; i--) {
        const m = this.liveMatches[i];
        nextMd = nextMd.slice(0, m.from) + replacement + nextMd.slice(m.to);
      }
      this.rawMarkdownDraft = nextMd;
      const html = this.markdownCodec.markdownToHtml(nextMd);
      this.applyExternalHtmlEdit(html);
      this.refreshFindMatches(false);
      return total;
    }

    if (!this.editor) return 0;
    const tr = this.editor.state.tr;
    for (let i = total - 1; i >= 0; i--) {
      const m = this.liveMatches[i];
      if (replacement) {
        tr.insertText(replacement, m.from, m.to);
      } else {
        tr.delete(m.from, m.to);
      }
    }
    this.editor.view.dispatch(tr);
    this.flushPendingEdit();
    this.refreshFindMatches(false);
    return total;
  }

      onRawMarkdownChange(nextMd: string): void {
    this.rawMarkdownDraft = nextMd;
    if (this.findOpen()) {
      this.refreshFindMatches(false);
    }
    if (!this.editable) return;
    if (this.inputDebounceTimer) {
      clearTimeout(this.inputDebounceTimer);
    }
    this.inputDebounceTimer = setTimeout(() => {
      const html = this.markdownCodec.markdownToHtml(this.rawMarkdownDraft);
      this.applyExternalHtmlEdit(html);
    }, 220);
  }

  execAction(action: string): void {
    if (!this.editor || !this.editable) return;
    const chain = this.editor.chain().focus();
    switch (action) {
      case 'h1':
        chain.toggleHeading({ level: 1 }).run();
        break;
      case 'h2':
        chain.toggleHeading({ level: 2 }).run();
        break;
      case 'p':
        chain.setParagraph().run();
        break;
      case 'bold':
        chain.toggleBold().run();
        break;
      case 'italic':
        chain.toggleItalic().run();
        break;
      case 'underline':
        chain.toggleUnderline().run();
        break;
      case 'bullet':
        chain.toggleBulletList().run();
        break;
      case 'ordered':
        chain.toggleOrderedList().run();
        break;
      case 'quote':
        chain.toggleBlockquote().run();
        break;
      case 'code':
        chain.toggleCodeBlock().run();
        break;
      case 'undo':
        chain.undo().run();
        break;
      case 'redo':
        chain.redo().run();
        break;
    }
  }

  isActive(name: string, attrs?: Record<string, unknown>): boolean {
    return Boolean(this.editor?.isActive(name, attrs));
  }

  private initTipTap(): void {
    const codec = this.markdownCodec;
    const highlightExtension = Extension.create({
      name: 'inPlaceDiffHighlight',
      addProseMirrorPlugins() {
        return [
          new Plugin<HighlightPluginState>({
            key: HIGHLIGHT_PLUGIN_KEY,
            state: {
              init: () => ({ target: null, kind: 'source' }),
              apply(tr, value) {
                const meta = tr.getMeta(HIGHLIGHT_PLUGIN_KEY) as HighlightPluginState | undefined;
                return meta ?? value;
              },
            },
            props: {
              decorations(state) {
                const pluginState = HIGHLIGHT_PLUGIN_KEY.getState(state);
                if (!pluginState) return DecorationSet.empty;
                return buildHighlightDecorations(state.doc, pluginState);
              },
            },
          }),
          new Plugin<FindPluginState>({
            key: FIND_PLUGIN_KEY,
            state: {
              init: () => ({ matches: [], activeIndex: -1 }),
              apply(tr, value) {
                const meta = tr.getMeta(FIND_PLUGIN_KEY) as FindPluginState | undefined;
                return meta ?? value;
              },
            },
            props: {
              decorations(state) {
                const pluginState = FIND_PLUGIN_KEY.getState(state);
                if (!pluginState) return DecorationSet.empty;
                return buildFindDecorations(state.doc, pluginState);
              },
            },
          }),
        ];
      },
    });

    this.editor = new Editor({
      element: this.editorHostRef.nativeElement,
      editable: this.editable,
      content: this.htmlContent || '<p></p>',
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
        }),
        DiffDelMark,
        DiffInsMark,
        highlightExtension,
      ],
      editorProps: {
        attributes: {
          class: 'md-prosemirror-doc',
          spellcheck: this.editable ? 'true' : 'false',
        },
        handlePaste: (_view, event) => {
          if (!this.editable) return false;
          const plain = event.clipboardData?.getData('text/plain') ?? '';
          const html = event.clipboardData?.getData('text/html') ?? '';
          if (plain && !html && codec.looksLikeMarkdown(plain)) {
            const converted = codec.markdownToHtml(plain);
            this.editor?.commands.insertContent(converted);
            return true;
          }
          return false;
        },
      },
      onFocus: () => {
        if (this.editable) this.focused.set(true);
      },
      onBlur: () => {
        this.focused.set(false);
        this.flushPendingEdit();
      },
      onUpdate: () => {
        if (!this.editable) return;
        if (this.findOpen()) {
          this.refreshFindMatches(false);
        }
        if (this.inputDebounceTimer) {
          clearTimeout(this.inputDebounceTimer);
        }
        this.inputDebounceTimer = setTimeout(() => {
          this.flushPendingEdit();
        }, 180);
      },
    });

    this.pushHighlightMeta();
  }

  private flushPendingEdit(): void {
    if (!this.editor || !this.editable) return;
    if (this.inputDebounceTimer) {
      clearTimeout(this.inputDebounceTimer);
      this.inputDebounceTimer = null;
    }
    const html = this.editor.getHTML();
    if (html && html !== this.htmlContent) {
      this.lastEmittedHtml = html;
      this.skipNextContentSync = true;
      this.htmlEdited.emit(html);
    }
  }

  private applyExternalHtmlEdit(html: string): void {
    if (this.editor) {
      this.editor.commands.setContent(html, { emitUpdate: false });
    }
    this.lastEmittedHtml = html;
    this.skipNextContentSync = true;
    this.htmlEdited.emit(html);
  }

  private pushHighlightMeta(): void {
    if (!this.editor) return;
    const tr = this.editor.state.tr.setMeta(HIGHLIGHT_PLUGIN_KEY, {
      target: this.highlightTarget,
      kind: this.highlightKind,
    } satisfies HighlightPluginState);
    this.editor.view.dispatch(tr);

    if (this.highlightTarget?.phrase?.trim()) {
      requestAnimationFrame(() => {
        const markEl = this.editorHostRef.nativeElement.querySelector('.md-inplace-mark');
        markEl?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      });
    }
  }

  private refreshFindMatches(scrollIntoView: boolean, preferredIndex?: number): void {
    const query = this.findQuery();
    const caseSens = this.caseSensitive();
    if (!query) {
      this.liveMatches = [];
      this.matchCount.set(0);
      this.activeMatchIndex.set(-1);
      this.pushFindMeta([], -1, false);
      return;
    }

    if (this.rawMode()) {
      const haystack = caseSens ? this.rawMarkdownDraft : this.rawMarkdownDraft.toLowerCase();
      const needle = caseSens ? query : query.toLowerCase();
      const rawMatches: FindMatchRange[] = [];
      let idx = haystack.indexOf(needle);
      while (idx !== -1) {
        rawMatches.push({ from: idx, to: idx + query.length });
        idx = haystack.indexOf(needle, idx + Math.max(1, needle.length));
      }
      this.liveMatches = rawMatches;
    } else if (this.editor) {
      this.liveMatches = collectPmTextMatches(this.editor.state.doc, query, caseSens);
    } else {
      this.liveMatches = [];
    }

    this.matchCount.set(this.liveMatches.length);
    if (this.liveMatches.length === 0) {
      this.activeMatchIndex.set(-1);
    } else if (preferredIndex !== undefined) {
      this.activeMatchIndex.set(Math.min(preferredIndex, this.liveMatches.length - 1));
    } else if (this.activeMatchIndex() < 0 || this.activeMatchIndex() >= this.liveMatches.length) {
      this.activeMatchIndex.set(0);
    }

    this.syncFindSelection(scrollIntoView);
  }

  private syncFindSelection(scrollIntoView: boolean): void {
    const active = this.activeMatchIndex();
    if (this.rawMode()) {
      this.pushFindMeta([], -1, false);
      if (scrollIntoView && active >= 0 && active < this.liveMatches.length) {
        const match = this.liveMatches[active];
        const ta = this.rawTextareaRef?.nativeElement;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(match.from, match.to);
        }
      }
      return;
    }
    this.pushFindMeta(this.liveMatches, active, scrollIntoView);
  }

  private pushFindMeta(
    matches: FindMatchRange[],
    activeIndex: number,
    scrollIntoView: boolean
  ): void {
    if (!this.editor) return;
    const tr = this.editor.state.tr.setMeta(FIND_PLUGIN_KEY, {
      matches,
      activeIndex,
    } satisfies FindPluginState);
    this.editor.view.dispatch(tr);

    if (scrollIntoView && activeIndex >= 0 && activeIndex < matches.length) {
      requestAnimationFrame(() => {
        const activeEl = this.editorHostRef.nativeElement.querySelector('.md-find-active');
        activeEl?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      });
    }
  }
}

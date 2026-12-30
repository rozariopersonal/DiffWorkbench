import {
  AfterViewInit,
  Component,
  ElementRef,
  EventEmitter,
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

const HIGHLIGHT_PLUGIN_KEY = new PluginKey<HighlightPluginState>('inPlaceDiffHighlight');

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
  imports: [FormsModule],
  templateUrl: './markdown-surface.component.html',
  styleUrl: './markdown-surface.component.scss',
})
export class MarkdownSurfaceComponent implements AfterViewInit, OnChanges, OnDestroy {
  private readonly markdownCodec = inject(MarkdownCodecService);

  @Input({ required: true }) htmlContent = '';
  @Input() highlightTarget: DiffHighlightTarget | null = null;
  @Input() highlightKind: 'source' | 'corrected' | 'final' = 'source';
  @Input() editable = false;

  @Output() viewportScroll = new EventEmitter<Event>();
  @Output() htmlEdited = new EventEmitter<string>();

  @ViewChild('scrollViewport', { static: true })
  scrollViewportRef!: ElementRef<HTMLDivElement>;

  @ViewChild('editorHost', { static: true })
  editorHostRef!: ElementRef<HTMLDivElement>;

  readonly focused = signal<boolean>(false);
  readonly rawMode = signal<boolean>(false);
  rawMarkdownDraft = '';

  private editor: Editor | null = null;
  private skipNextContentSync = false;
  private lastEmittedHtml: string | null = null;
  private inputDebounceTimer: ReturnType<typeof setTimeout> | null = null;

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
    } else if (changes['highlightTarget'] || changes['highlightKind']) {
      this.pushHighlightMeta();
    }

    if (changes['editable']) {
      this.editor.setEditable(this.editable);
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
  }

  onRawMarkdownChange(nextMd: string): void {
    this.rawMarkdownDraft = nextMd;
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
}

import {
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
import { renderAsync } from 'docx-preview';
import { DocxBuilderService } from '../../services/docx-builder.service';

@Component({
  selector: 'app-docx-surface',
  standalone: true,
  imports: [],
  templateUrl: './docx-surface.component.html',
  styleUrl: './docx-surface.component.scss',
})
export class DocxSurfaceComponent implements OnChanges, OnDestroy {
  private readonly docxBuilder = inject(DocxBuilderService);

  @Input({ required: true }) htmlContent = '';
  @Input() highlightPhrase: string | null = null;
  @Input() highlightKind: 'source' | 'corrected' | 'final' = 'source';
  @Input() editable = false;

  @Output() viewportScroll = new EventEmitter<Event>();
  @Output() htmlEdited = new EventEmitter<string>();

  @ViewChild('scrollViewport', { static: true })
  scrollViewportRef!: ElementRef<HTMLDivElement>;

  @ViewChild('docxHost', { static: true })
  docxHostRef!: ElementRef<HTMLDivElement>;

  readonly rendering = signal<boolean>(false);
  readonly focused = signal<boolean>(false);

  private renderGeneration = 0;
  private destroyed = false;
  private skipNextRender = false;
  private lastEmittedHtml: string | null = null;
  private inputDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['htmlContent']) {
      if (this.skipNextRender && this.htmlContent === this.lastEmittedHtml) {
        this.skipNextRender = false;
        return;
      }
      this.skipNextRender = false;
      void this.renderDocx();
    } else if (changes['highlightPhrase'] || changes['highlightKind']) {
      this.applyInPlaceHighlight();
    } else if (changes['editable']) {
      this.syncEditableAttr();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.inputDebounceTimer) {
      clearTimeout(this.inputDebounceTimer);
    }
  }

  getScrollElement(): HTMLElement {
    return this.scrollViewportRef.nativeElement;
  }

  onScroll(event: Event): void {
    this.viewportScroll.emit(event);
  }

  execFormat(command: string, value?: string): void {
    if (!this.editable) return;
    const article = this.docxHostRef.nativeElement.querySelector('article') as HTMLElement | null;
    if (article && document.activeElement !== article && !article.contains(document.activeElement)) {
      article.focus();
    }
    document.execCommand(command, false, value);
    this.emitEditedContent();
  }

  onHostFocusIn(): void {
    if (this.editable) {
      this.focused.set(true);
    }
  }

  onHostFocusOut(): void {
    if (!this.editable) return;
    this.focused.set(false);
    if (this.inputDebounceTimer) {
      clearTimeout(this.inputDebounceTimer);
      this.inputDebounceTimer = null;
    }
    this.emitEditedContent();
  }

  onHostInput(): void {
    if (!this.editable) return;
    if (this.inputDebounceTimer) {
      clearTimeout(this.inputDebounceTimer);
    }
    this.inputDebounceTimer = setTimeout(() => {
      this.emitEditedContent();
    }, 180);
  }

  private emitEditedContent(): void {
    const article = this.docxHostRef.nativeElement.querySelector('article');
    if (!article) return;
    const html = this.serializeArticleToHtml(article as HTMLElement);
    if (html && html !== this.htmlContent) {
      this.lastEmittedHtml = html;
      this.skipNextRender = true;
      this.htmlEdited.emit(html);
    }
  }

  private syncEditableAttr(): void {
    const article = this.docxHostRef.nativeElement.querySelector('article');
    if (!article) return;
    if (this.editable) {
      article.setAttribute('contenteditable', 'true');
      article.setAttribute('spellcheck', 'true');
    } else {
      article.removeAttribute('contenteditable');
      article.removeAttribute('spellcheck');
    }
  }

  private async renderDocx(): Promise<void> {
    const gen = ++this.renderGeneration;
    this.rendering.set(true);

    try {
      const blob = await this.docxBuilder.buildDocxBlobFromHtml(this.htmlContent);
      if (this.destroyed || gen !== this.renderGeneration) return;

      const host = this.docxHostRef.nativeElement;
      host.innerHTML = '';

      await renderAsync(blob, host, undefined, {
        className: 'docx-sheet',
        inWrapper: true,
        ignoreWidth: true,
        ignoreHeight: true,
        ignoreFonts: false,
        breakPages: false,
        renderHeaders: false,
        renderFooters: false,
      });

      if (this.destroyed || gen !== this.renderGeneration) return;

      this.syncEditableAttr();
      this.applyInPlaceHighlight();
    } catch {
      if (!this.destroyed && gen === this.renderGeneration) {
        const host = this.docxHostRef.nativeElement;
        host.innerHTML = `<div class="docx-sheet-wrapper"><section class="docx-sheet"><article>${this.htmlContent}</article></section></div>`;
        this.syncEditableAttr();
        this.applyInPlaceHighlight();
      }
    } finally {
      if (!this.destroyed && gen === this.renderGeneration) {
        this.rendering.set(false);
      }
    }
  }

  private applyInPlaceHighlight(): void {
    const host = this.docxHostRef.nativeElement;
    this.clearHighlights(host);

    const phrase = this.highlightPhrase?.trim();
    if (!phrase) return;

    const blocks = Array.from(host.querySelectorAll('p, li, h1, h2, h3, h4'));
    let firstMark: HTMLElement | null = null;

    for (const block of blocks) {
      const mark = this.highlightPhraseInBlock(block as HTMLElement, phrase);
      if (mark && !firstMark) {
        firstMark = mark;
      }
    }

    if (firstMark) {
      firstMark.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
  }

  private clearHighlights(root: HTMLElement): void {
    const marks = Array.from(root.querySelectorAll('mark.docx-inplace-mark'));
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
      parent.normalize();
    }
  }

  private highlightPhraseInBlock(block: HTMLElement, phrase: string): HTMLElement | null {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const segments: { node: Text; start: number; end: number }[] = [];
    let fullText = '';

    let current = walker.nextNode();
    while (current) {
      const textNode = current as Text;
      const value = textNode.nodeValue ?? '';
      if (value.length > 0) {
        const start = fullText.length;
        fullText += value;
        segments.push({ node: textNode, start, end: fullText.length });
      }
      current = walker.nextNode();
    }

    if (!fullText) return null;

    let matchStart = fullText.indexOf(phrase);
    if (matchStart === -1) {
      matchStart = fullText.toLowerCase().indexOf(phrase.toLowerCase());
    }
    if (matchStart === -1) return null;

    const matchEnd = matchStart + phrase.length;
    let firstCreatedMark: HTMLElement | null = null;

    for (let i = segments.length - 1; i >= 0; i--) {
      const seg = segments[i];
      if (seg.end <= matchStart || seg.start >= matchEnd) continue;

      const localStart = Math.max(0, matchStart - seg.start);
      const localEnd = Math.min(seg.node.length, matchEnd - seg.start);

      let targetNode = seg.node;
      if (localEnd < targetNode.length) {
        targetNode.splitText(localEnd);
      }
      if (localStart > 0) {
        targetNode = targetNode.splitText(localStart);
      }

      const mark = document.createElement('mark');
      mark.className = `docx-inplace-mark docx-inplace-${this.highlightKind}`;
      targetNode.parentNode?.insertBefore(mark, targetNode);
      mark.appendChild(targetNode);
      firstCreatedMark = mark;
    }

    return firstCreatedMark;
  }

  private serializeArticleToHtml(article: HTMLElement): string {
    const blocks: string[] = [];
    const elements = Array.from(article.children) as HTMLElement[];

    for (const el of elements) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'ul' || tag === 'ol') {
        const items = Array.from(el.querySelectorAll('li'))
          .map((li) => `<li>${this.serializeInline(li)}</li>`)
          .join('');
        if (items) blocks.push(`<${tag}>${items}</${tag}>`);
        continue;
      }

      const inline = this.serializeInline(el);
      if (!inline.trim()) continue;

      const cls = el.className || '';
      const isHeading =
        tag === 'h1' ||
        tag === 'h2' ||
        tag === 'h3' ||
        cls.includes('Heading');
      if (isHeading) {
        blocks.push(`<h2>${inline}</h2>`);
      } else {
        blocks.push(`<p>${inline}</p>`);
      }
    }

    return blocks.join('');
  }

  private serializeInline(root: Node): string {
    let out = '';
    for (const child of Array.from(root.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += this.escapeHtml(child.textContent ?? '');
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        const tag = el.tagName.toLowerCase();
        const inner = this.serializeInline(el);
        if (!inner) continue;

        const weight = el.style?.fontWeight ?? '';
        const decor = el.style?.textDecoration || el.style?.textDecorationLine || '';
        const color = el.style?.color ?? '';

        let wrapped = inner;
        if (tag === 'del' || tag === 's' || decor.includes('line-through') || color.includes('220, 38, 38')) {
          wrapped = `<del>${wrapped}</del>`;
        } else if (tag === 'ins' || color.includes('21, 128, 61')) {
          wrapped = `<ins>${wrapped}</ins>`;
        }
        if (tag === 'u' || decor.includes('underline')) {
          wrapped = `<u>${wrapped}</u>`;
        }
        if (tag === 'em' || tag === 'i' || el.style?.fontStyle === 'italic') {
          wrapped = `<em>${wrapped}</em>`;
        }
        if (tag === 'strong' || tag === 'b' || weight === 'bold' || Number(weight) >= 600) {
          wrapped = `<strong>${wrapped}</strong>`;
        }
        out += wrapped;
      }
    }
    return out;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}

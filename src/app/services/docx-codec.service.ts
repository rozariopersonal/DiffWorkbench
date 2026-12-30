import { Injectable, inject } from '@angular/core';
import JSZip from 'jszip';
import { EditorPage, EditorProject } from '../models/editor.models';
import { DocxBuilderService } from './docx-builder.service';

interface ParsedBodyItem {
  bodyIndex: number;
  html: string;
  textLength: number;
  breakBefore: boolean;
  breakAfter: boolean;
  isListItem: boolean;
}

@Injectable({ providedIn: 'root' })
export class DocxCodecService {
  private readonly docxBuilder = inject(DocxBuilderService);
  private readonly wNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  async importDocxFromBase64(
    fileName: string,
    base64: string
  ): Promise<{
    sourceFileName: string;
    sourceDocxBase64: string;
    pages: EditorPage[];
  }> {
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const docXmlText = await zip.file('word/document.xml')?.async('string');
    if (!docXmlText) {
      throw new Error('Invalid .docx file: word/document.xml not found.');
    }

    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(docXmlText, 'application/xml');
    const body = xmlDoc.getElementsByTagNameNS(this.wNs, 'body')[0];
    if (!body) {
      throw new Error('Invalid .docx file: <w:body> not found.');
    }

    const bodyChildren = Array.from(body.children);
    const items: ParsedBodyItem[] = [];

    for (let i = 0; i < bodyChildren.length; i++) {
      const el = bodyChildren[i];
      if (el.localName === 'sectPr') continue;

      if (el.localName === 'p') {
        const parsed = this.parseParagraphElement(el, i);
        if (parsed.html || parsed.breakBefore || parsed.breakAfter) {
          items.push(parsed);
        }
      } else if (el.localName === 'tbl') {
        const text = this.extractAllText(el).trim();
        if (text) {
          items.push({
            bodyIndex: i,
            html: `<p>${this.escapeHtml(text)}</p>`,
            textLength: text.length,
            breakBefore: false,
            breakAfter: false,
            isListItem: false,
          });
        }
      }
    }

    const rawGroups = this.splitItemsIntoPages(items);
    const now = Date.now();
    const pages: EditorPage[] = rawGroups.map((group, idx) => {
      const pageNum = idx + 1;
      const html = this.mergeListHtml(group.map((item) => item.html));
      const firstTitle = this.derivePageTitle(group, pageNum);
      const startIdx = group.length > 0 ? group[0].bodyIndex : 0;
      const endIdx = group.length > 0 ? group[group.length - 1].bodyIndex + 1 : 0;

      return {
        id: `page-docx-${now}-${pageNum}`,
        title: firstTitle,
        pageNumber: pageNum,
        status: 'pending',
        sourceOrigin: 'DOCX',
        sourceHtml: html || `<p>(Empty Page ${pageNum})</p>`,
        correctedHtml: html || `<p>(Empty Page ${pageNum})</p>`,
        docxParaStart: startIdx,
        docxParaEnd: endIdx,
        hunks: [],
      };
    });

    if (pages.length === 0) {
      pages.push({
        id: `page-docx-${now}-1`,
        title: 'Page 1 — Imported Document',
        pageNumber: 1,
        status: 'pending',
        sourceOrigin: 'DOCX',
        sourceHtml: '<p></p>',
        correctedHtml: '<p></p>',
        hunks: [],
      });
    }

    return {
      sourceFileName: fileName,
      sourceDocxBase64: base64,
      pages,
    };
  }

  async exportProjectToDocxBase64(
    project: EditorProject,
    finalPagesHtml: string[]
  ): Promise<string> {
    if (!project.sourceDocxBase64) {
      const combinedHtml = finalPagesHtml
        .map((html) => this.stripDeletedMarkup(html))
        .join('');
      const blob = await this.docxBuilder.buildDocxBlobFromHtml(combinedHtml);
      return this.blobToBase64(blob);
    }

    const zip = await JSZip.loadAsync(project.sourceDocxBase64, { base64: true });
    const docXmlText = await zip.file('word/document.xml')?.async('string');
    if (!docXmlText) {
      const combinedHtml = finalPagesHtml
        .map((html) => this.stripDeletedMarkup(html))
        .join('');
      const blob = await this.docxBuilder.buildDocxBlobFromHtml(combinedHtml);
      return this.blobToBase64(blob);
    }

    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(docXmlText, 'application/xml');
    const body = xmlDoc.getElementsByTagNameNS(this.wNs, 'body')[0];

    if (body) {
      const bodyChildren = Array.from(body.children);
      for (let pageIdx = 0; pageIdx < project.pages.length; pageIdx++) {
        const page = project.pages[pageIdx];
        const cleanHtml = this.stripDeletedMarkup(finalPagesHtml[pageIdx] ?? page.sourceHtml);
        const targetParagraphs = this.collectParagraphElementsInRange(
          bodyChildren,
          page.docxParaStart ?? 0,
          page.docxParaEnd ?? bodyChildren.length
        );
        const htmlBlocks = this.extractHtmlBlocks(cleanHtml);

        const count = Math.min(targetParagraphs.length, htmlBlocks.length);
        for (let i = 0; i < count; i++) {
          this.patchParagraphRuns(xmlDoc, targetParagraphs[i], htmlBlocks[i]);
        }
      }
    }

    const serializer = new XMLSerializer();
    const updatedXml = serializer.serializeToString(xmlDoc);
    zip.file('word/document.xml', updatedXml);

    return zip.generateAsync({ type: 'base64' });
  }

  base64ToBlob(base64: string, mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'): Blob {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }

  async fileToBase64(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  private async blobToBase64(blob: Blob): Promise<string> {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  private parseParagraphElement(pEl: Element, bodyIndex: number): ParsedBodyItem {
    const pPr = this.firstChildNamed(pEl, 'pPr');
    const pStyle = pPr ? this.firstChildNamed(pPr, 'pStyle')?.getAttribute('w:val') ?? '' : '';
    const isListItem = Boolean(pPr && this.firstChildNamed(pPr, 'numPr'));

    const pageBreakBeforeEl = pPr ? this.firstChildNamed(pPr, 'pageBreakBefore') : null;
    const breakBefore =
      Boolean(pageBreakBeforeEl) &&
      pageBreakBeforeEl?.getAttribute('w:val') !== '0' &&
      pageBreakBeforeEl?.getAttribute('w:val') !== 'false';

    const hasSectPr = Boolean(pPr && this.firstChildNamed(pPr, 'sectPr'));

    let hasExplicitBreak = false;
    let hasLastRenderedBreak = false;
    let inlineHtml = '';
    let plainLen = 0;

    for (const child of Array.from(pEl.children)) {
      if (child.localName === 'r') {
        const rPr = this.firstChildNamed(child, 'rPr');
        const bold = this.isToggleEnabled(rPr, 'b');
        const italic = this.isToggleEnabled(rPr, 'i');
        const uEl = rPr ? this.firstChildNamed(rPr, 'u') : null;
        const underline = Boolean(uEl) && uEl?.getAttribute('w:val') !== 'none';

        for (const rChild of Array.from(child.children)) {
          if (rChild.localName === 'br' && rChild.getAttribute('w:type') === 'page') {
            hasExplicitBreak = true;
          } else if (rChild.localName === 'lastRenderedPageBreak') {
            hasLastRenderedBreak = true;
          } else if (rChild.localName === 't' || rChild.localName === 'delText') {
            const txt = rChild.textContent ?? '';
            if (txt) {
              plainLen += txt.length;
              let wrapped = this.escapeHtml(txt);
              if (underline) wrapped = `<u>${wrapped}</u>`;
              if (italic) wrapped = `<em>${wrapped}</em>`;
              if (bold) wrapped = `<strong>${wrapped}</strong>`;
              inlineHtml += wrapped;
            }
          } else if (rChild.localName === 'tab') {
            inlineHtml += ' ';
            plainLen += 1;
          }
        }
      } else if (child.localName === 'hyperlink') {
        const txt = this.extractAllText(child);
        if (txt) {
          plainLen += txt.length;
          inlineHtml += this.escapeHtml(txt);
        }
      }
    }

    let html = '';
    if (inlineHtml.trim()) {
      if (/heading/i.test(pStyle) || pStyle === 'Title' || pStyle === 'Subtitle') {
        html = `<h2>${inlineHtml}</h2>`;
      } else if (isListItem) {
        html = `<li>${inlineHtml}</li>`;
      } else {
        html = `<p>${inlineHtml}</p>`;
      }
    }

    return {
      bodyIndex,
      html,
      textLength: plainLen,
      breakBefore: breakBefore || hasLastRenderedBreak,
      breakAfter: hasExplicitBreak || hasSectPr,
      isListItem,
    };
  }

  private splitItemsIntoPages(items: ParsedBodyItem[]): ParsedBodyItem[][] {
    const hasWordBreakMarkers = items.some((it) => it.breakBefore || it.breakAfter);
    const pages: ParsedBodyItem[][] = [];
    let current: ParsedBodyItem[] = [];

    if (hasWordBreakMarkers) {
      for (const item of items) {
        if (item.breakBefore && current.length > 0) {
          pages.push(current);
          current = [];
        }
        if (item.html) {
          current.push(item);
        }
        if (item.breakAfter && current.length > 0) {
          pages.push(current);
          current = [];
        }
      }
      if (current.length > 0) {
        pages.push(current);
      }
      return pages;
    }

    // Fallback pagination for documents lacking cached page break XML markers
    const maxCharsPerPage = 2000;
    let charCount = 0;
    for (const item of items) {
      if (!item.html) continue;
      if (current.length > 0 && charCount + item.textLength > maxCharsPerPage) {
        pages.push(current);
        current = [];
        charCount = 0;
      }
      current.push(item);
      charCount += item.textLength;
    }
    if (current.length > 0) {
      pages.push(current);
    }
    return pages;
  }

  private mergeListHtml(fragments: string[]): string {
    const out: string[] = [];
    let listBuffer: string[] = [];

    const flushList = () => {
      if (listBuffer.length > 0) {
        out.push(`<ul>${listBuffer.join('')}</ul>`);
        listBuffer = [];
      }
    };

    for (const frag of fragments) {
      if (frag.startsWith('<li>')) {
        listBuffer.push(frag);
      } else {
        flushList();
        out.push(frag);
      }
    }
    flushList();
    return out.join('');
  }

  private derivePageTitle(group: ParsedBodyItem[], pageNum: number): string {
    const headingItem = group.find((it) => it.html.startsWith('<h2>') || it.html.startsWith('<h1>'));
    if (headingItem) {
      const text = headingItem.html.replace(/<[^>]+>/g, '').trim();
      if (text) {
        return text.length > 48 ? `${text.slice(0, 48).trimEnd()}…` : text;
      }
    }
    const firstItem = group.find((it) => it.html.trim().length > 0);
    if (firstItem) {
      const text = firstItem.html.replace(/<[^>]+>/g, '').trim();
      if (text) {
        return text.length > 48 ? `${text.slice(0, 48).trimEnd()}…` : text;
      }
    }
    return `Page ${pageNum}`;
  }

  private collectParagraphElementsInRange(
    bodyChildren: Element[],
    start: number,
    end: number
  ): Element[] {
    const paragraphs: Element[] = [];
    for (let i = start; i < Math.min(end, bodyChildren.length); i++) {
      const el = bodyChildren[i];
      if (el.localName === 'p' && this.extractAllText(el).trim().length > 0) {
        paragraphs.push(el);
      }
    }
    return paragraphs;
  }

  private extractHtmlBlocks(html: string): HTMLElement[] {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const blocks: HTMLElement[] = [];
    for (const child of Array.from(doc.body.children) as HTMLElement[]) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'ul' || tag === 'ol') {
        blocks.push(...(Array.from(child.querySelectorAll('li')) as HTMLElement[]));
      } else {
        blocks.push(child);
      }
    }
    return blocks;
  }

  private patchParagraphRuns(xmlDoc: XMLDocument, pEl: Element, blockEl: HTMLElement): void {
    const firstRun = this.firstChildNamed(pEl, 'r');
    const templateRPr = firstRun ? this.firstChildNamed(firstRun, 'rPr')?.cloneNode(true) : null;

    // Remove existing runs while keeping w:pPr intact
    for (const child of Array.from(pEl.children)) {
      if (child.localName === 'r' || child.localName === 'hyperlink') {
        pEl.removeChild(child);
      }
    }

    const runs = this.extractFormattedTextSegments(blockEl, {
      bold: false,
      italic: false,
      underline: false,
    });

    for (const seg of runs) {
      const rEl = xmlDoc.createElementNS(this.wNs, 'w:r');
      const rPr = templateRPr
        ? (templateRPr.cloneNode(true) as Element)
        : xmlDoc.createElementNS(this.wNs, 'w:rPr');

      if (seg.bold && !this.firstChildNamed(rPr, 'b')) {
        rPr.appendChild(xmlDoc.createElementNS(this.wNs, 'w:b'));
      }
      if (seg.italic && !this.firstChildNamed(rPr, 'i')) {
        rPr.appendChild(xmlDoc.createElementNS(this.wNs, 'w:i'));
      }
      if (seg.underline && !this.firstChildNamed(rPr, 'u')) {
        const uEl = xmlDoc.createElementNS(this.wNs, 'w:u');
        uEl.setAttribute('w:val', 'single');
        rPr.appendChild(uEl);
      }
      if (rPr.children.length > 0) {
        rEl.appendChild(rPr);
      }

      const tEl = xmlDoc.createElementNS(this.wNs, 'w:t');
      tEl.setAttribute('xml:space', 'preserve');
      tEl.textContent = seg.text;
      rEl.appendChild(tEl);
      pEl.appendChild(rEl);
    }
  }

  private extractFormattedTextSegments(
    node: Node,
    style: { bold: boolean; italic: boolean; underline: boolean }
  ): Array<{ text: string; bold: boolean; italic: boolean; underline: boolean }> {
    const out: Array<{ text: string; bold: boolean; italic: boolean; underline: boolean }> = [];
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent ?? '';
        if (text) out.push({ text, ...style });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        const tag = el.tagName.toLowerCase();
        if (tag === 'del' || tag === 's') continue;
        out.push(
          ...this.extractFormattedTextSegments(el, {
            bold: style.bold || tag === 'strong' || tag === 'b',
            italic: style.italic || tag === 'em' || tag === 'i',
            underline: style.underline || tag === 'u',
          })
        );
      }
    }
    return out;
  }

  private stripDeletedMarkup(html: string): string {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html || '<p></p>', 'text/html');
    for (const del of Array.from(doc.querySelectorAll('del, s'))) {
      del.remove();
    }
    for (const ins of Array.from(doc.querySelectorAll('ins'))) {
      const parent = ins.parentNode;
      if (!parent) continue;
      while (ins.firstChild) {
        parent.insertBefore(ins.firstChild, ins);
      }
      parent.removeChild(ins);
    }
    return doc.body.innerHTML;
  }

  private firstChildNamed(parent: Element, localName: string): Element | null {
    for (const child of Array.from(parent.children)) {
      if (child.localName === localName) return child;
    }
    return null;
  }

  private isToggleEnabled(rPr: Element | null, tag: string): boolean {
    if (!rPr) return false;
    const el = this.firstChildNamed(rPr, tag);
    if (!el) return false;
    const val = el.getAttribute('w:val');
    return val !== '0' && val !== 'false';
  }

  private extractAllText(el: Element): string {
    let out = '';
    const texts = el.getElementsByTagNameNS(this.wNs, 't');
    for (const t of Array.from(texts)) {
      out += t.textContent ?? '';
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

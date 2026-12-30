import { Injectable } from '@angular/core';
import { marked } from 'marked';
import TurndownService from 'turndown';
import { EditorPage } from '../models/editor.models';

@Injectable({ providedIn: 'root' })
export class MarkdownCodecService {
  private readonly turndown = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
  });

  constructor() {
    this.turndown.addRule('del', {
      filter: ['del', 's'],
      replacement: (content) => `~~${content}~~`,
    });
    this.turndown.addRule('ins', {
      filter: 'ins',
      replacement: (content) => content,
    });
    this.turndown.addRule('underline', {
      filter: 'u',
      replacement: (content) => `<u>${content}</u>`,
    });
  }

  markdownToHtml(markdown: string): string {
    const trimmed = (markdown ?? '').trim();
    if (!trimmed) return '<p></p>';
    const rendered = marked.parse(trimmed, { async: false, gfm: true, breaks: false });
    return typeof rendered === 'string' && rendered.trim() ? rendered : '<p></p>';
  }

  htmlToMarkdown(html: string): string {
    if (!html || !html.trim()) return '';
    return this.turndown.turndown(html).trim();
  }

  looksLikeMarkdown(text: string): boolean {
    if (!text) return false;
    return (
      /^#{1,6}\s+/m.test(text) ||
      /\*\*[^*\n]+\*\*/.test(text) ||
      /(^|\n)[-*+]\s+\S/.test(text) ||
      /(^|\n)\d+\.\s+\S/.test(text) ||
      /^>\s+/m.test(text) ||
      /```[\s\S]*?```/.test(text)
    );
  }

  importMarkdownFile(fileName: string, markdownText: string): {
    sourceFileName: string;
    pages: EditorPage[];
  } {
    const chunks = this.splitMarkdownIntoPages(markdownText);
    const now = Date.now();

    const pages: EditorPage[] = chunks.map((chunk, idx) => {
      const pageNum = idx + 1;
      const html = this.markdownToHtml(chunk);
      const title = this.extractPageTitle(chunk, pageNum);
      return {
        id: `page-md-${now}-${pageNum}`,
        title,
        pageNumber: pageNum,
        status: 'pending',
        sourceOrigin: 'MD',
        sourceHtml: html,
        correctedHtml: html,
        hunks: [],
      };
    });

    if (pages.length === 0) {
      pages.push({
        id: `page-md-${now}-1`,
        title: fileName.replace(/\.(md|markdown)$/i, '') || 'Page 1',
        pageNumber: 1,
        status: 'pending',
        sourceOrigin: 'MD',
        sourceHtml: '<p></p>',
        correctedHtml: '<p></p>',
        hunks: [],
      });
    }

    return { sourceFileName: fileName, pages };
  }

  private splitMarkdownIntoPages(markdown: string): string[] {
    const normalized = (markdown ?? '').replace(/\r\n/g, '\n').trim();
    if (!normalized) return [];

    // 1. Split on explicit horizontal-rule page breaks outside code fences
    const lines = normalized.split('\n');
    const hrPages: string[] = [];
    let buf: string[] = [];
    let inFence = false;
    let foundHrBreak = false;

    for (const line of lines) {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
      }
      if (!inFence && /^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
        foundHrBreak = true;
        const chunk = buf.join('\n').trim();
        if (chunk) hrPages.push(chunk);
        buf = [];
      } else {
        buf.push(line);
      }
    }
    const tail = buf.join('\n').trim();
    if (tail) hrPages.push(tail);

    if (foundHrBreak && hrPages.length > 0) {
      return hrPages;
    }

    // 2. Otherwise split by top-level `# Heading` if 2 or more exist
    const h1Pages: string[] = [];
    buf = [];
    inFence = false;
    for (const line of lines) {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
      }
      if (!inFence && /^#\s+\S/.test(line) && buf.join('\n').trim().length > 0) {
        h1Pages.push(buf.join('\n').trim());
        buf = [line];
      } else {
        buf.push(line);
      }
    }
    const h1Tail = buf.join('\n').trim();
    if (h1Tail) h1Pages.push(h1Tail);

    return h1Pages.length > 1 ? h1Pages : [normalized];
  }

  private extractPageTitle(markdownChunk: string, pageNum: number): string {
    const lines = markdownChunk.split('\n').map((l) => l.trim()).filter(Boolean);
    const headingLine = lines.find((l) => /^#{1,6}\s+/.test(l));
    const rawTitle = headingLine
      ? headingLine.replace(/^#{1,6}\s+/, '')
      : lines[0] ?? '';

    const clean = rawTitle
      .replace(/[*_`~]/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .trim();

    if (!clean) return `Page ${pageNum}`;
    return clean.length > 48 ? `${clean.slice(0, 48).trimEnd()}…` : clean;
  }
}

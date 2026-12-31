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

  unwrapMarkdownFence(rawText: string): string {
    const trimmed = (rawText ?? '').trim();
    if (!trimmed) return '';

    const exactMatch = trimmed.match(/^(`{3,})(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n\1$/i);
    if (exactMatch) {
      return exactMatch[2].trim();
    }

    // If the user pastes an entire LLM reply (intro + fenced Markdown block + corrections table),
    // automatically extract the fenced Markdown block.
    const labeledBlock = trimmed.match(/(`{3,})(?:markdown|md)[ \t]*\r?\n([\s\S]*?)\r?\n\1/i);
    if (labeledBlock) {
      return labeledBlock[2].trim();
    }

    const firstGenericBlock = trimmed.match(/(`{3,})[ \t]*\r?\n([\s\S]*?)\r?\n\1/);
    if (firstGenericBlock && trimmed.includes('|')) {
      return firstGenericBlock[2].trim();
    }

    return rawText ?? '';
  }

  buildProofreadingPrompt(markdownText: string, pageTitle?: string): string {
    const sourceMd = (markdownText ?? '').trim();
    const fence = sourceMd.includes('```') ? '````' : '```';
    const titleLine = pageTitle?.trim() ? `Page title: ${pageTitle.trim()}\n\n` : '';

    return [
      'You are an expert proofreader and copyeditor. Carefully proofread the following Markdown page and correct all kinds of errors—including spelling, typos, grammar, punctuation, diacritics/orthography, capitalization, spacing, Markdown/formatting mistakes, awkward phrasing, word choice, and consistency—while staying in the exact language of the source text.',
      '',
      'Strict requirements:',
      '1. Preserve the exact original meaning, tone, structure, headings, lists, paragraph breaks, and Markdown formatting. Only change what is needed to fix errors.',
      '2. First, output the complete proofread text as exact Markdown inside a single copyable fenced code block (` ```markdown ... ``` `) with nothing else inside that block so it can be copied directly.',
      '3. Immediately after the code block, render a Markdown table listing every correction you made using these columns:',
      '| # | Original | Corrected | Error Type | Reason |',
      '',
      `${titleLine}Source page Markdown:`,
      `${fence}markdown`,
      sourceMd,
      fence,
    ].join('\n');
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

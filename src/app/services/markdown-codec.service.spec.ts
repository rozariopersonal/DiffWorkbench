import { TestBed } from '@angular/core/testing';
import { MarkdownCodecService } from './markdown-codec.service';
import { DocxBuilderService } from './docx-builder.service';

describe('MarkdownCodecService', () => {
  let codec: MarkdownCodecService;
  let docxBuilder: DocxBuilderService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    codec = TestBed.inject(MarkdownCodecService);
    docxBuilder = TestBed.inject(DocxBuilderService);
  });

  it('imports a multi-page Markdown file using page titles for navigation', () => {
    const md = [
      '# Executive Summary',
      '',
      'Our team delivered **record readership** in Q4.',
      '',
      '---',
      '',
      '## Financial Highlights',
      '',
      'Revenue increased by *14.2%* year-over-year.',
    ].join('\n');

    const res = codec.importMarkdownFile('Report.md', md);
    expect(res.pages.length).toBe(2);
    expect(res.pages[0].title).toBe('Executive Summary');
    expect(res.pages[1].title).toBe('Financial Highlights');
    expect(res.pages[0].sourceOrigin).toBe('MD');
    expect(res.pages[0].sourceHtml).toContain('<h1>Executive Summary</h1>');
    expect(res.pages[1].sourceHtml).toContain('<h2>Financial Highlights</h2>');
  });

  it('exports Markdown-rendered HTML to a valid .docx Blob', async () => {
    const html = codec.markdownToHtml('# Title\n\n- First **bold** item\n- Second *italic* item');
    const blob = await docxBuilder.buildDocxBlobFromHtml(html);
    expect(blob.size).toBeGreaterThan(1000);
  });

  it('builds an LLM proofreading prompt with Markdown block and corrections table instructions', () => {
    const sourceMd = '# Draft Page\n\nThs is a smple paragraph with ```inline``` fences.';
    const prompt = codec.buildProofreadingPrompt(sourceMd, 'Draft Page');

    expect(prompt).toContain('proofread');
    expect(prompt).toContain('all kinds of errors');
    expect(prompt).toContain('fenced code block');
    expect(prompt).toContain('| # | Original | Corrected | Error Type | Reason |');
    expect(prompt).toContain('Page title: Draft Page');
    expect(prompt).toContain('````markdown');
    expect(prompt).toContain(sourceMd);
  });

  it('unwraps an outer fenced markdown block returned by an LLM', () => {
    const wrapped = '```markdown\n# Cleaned Title\n\nProofread body.\n```';
    expect(codec.unwrapMarkdownFence(wrapped)).toBe('# Cleaned Title\n\nProofread body.');
    expect(codec.unwrapMarkdownFence('# Plain heading')).toBe('# Plain heading');
  });

  it('extracts the fenced markdown block from a full LLM reply with a corrections table', () => {
    const fullReply = [
      'Here is your proofread Markdown page:',
      '',
      '```markdown',
      '# Corrected Heading',
      '',
      'Fixed sentence here.',
      '```',
      '',
      '| # | Original | Corrected | Error Type | Reason |',
      '|---|----------|-----------|------------|--------|',
      '| 1 | Fixd | Fixed | Spelling | Typo |',
    ].join('\n');

    expect(codec.unwrapMarkdownFence(fullReply)).toBe('# Corrected Heading\n\nFixed sentence here.');
  });
});

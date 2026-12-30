import { Injectable } from '@angular/core';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';

interface InlineStyleState {
  bold: boolean;
  italics: boolean;
  underline: boolean;
  strike?: boolean;
  color?: string;
}

@Injectable({ providedIn: 'root' })
export class DocxBuilderService {
  async buildDocxBlobFromHtml(html: string): Promise<Blob> {
    const parser = new DOMParser();
    const parsed = parser.parseFromString(html || '<p></p>', 'text/html');
    const paragraphs: Paragraph[] = [];

    const children = Array.from(parsed.body.children);
    if (children.length === 0) {
      const text = parsed.body.textContent?.trim() ?? '';
      paragraphs.push(new Paragraph({ children: [new TextRun(text)] }));
    } else {
      for (const el of children) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
          paragraphs.push(
            new Paragraph({
              heading:
                tag === 'h1'
                  ? HeadingLevel.HEADING_1
                  : tag === 'h2'
                    ? HeadingLevel.HEADING_2
                    : HeadingLevel.HEADING_3,
              spacing: { before: 160, after: 120 },
              children: this.extractRuns(el, { bold: true, italics: false, underline: false }),
            })
          );
        } else if (tag === 'ul') {
          const items = Array.from(el.querySelectorAll('li'));
          for (const li of items) {
            paragraphs.push(
              new Paragraph({
                bullet: { level: 0 },
                spacing: { after: 100 },
                children: this.extractRuns(li, { bold: false, italics: false, underline: false }),
              })
            );
          }
        } else if (tag === 'ol') {
          const items = Array.from(el.querySelectorAll('li'));
          items.forEach((li, idx) => {
            paragraphs.push(
              new Paragraph({
                spacing: { after: 100 },
                children: [
                  new TextRun({ text: `${idx + 1}. ` }),
                  ...this.extractRuns(li, { bold: false, italics: false, underline: false }),
                ],
              })
            );
          });
        } else if (tag === 'blockquote') {
          paragraphs.push(
            new Paragraph({
              indent: { left: 480 },
              spacing: { after: 140 },
              children: this.extractRuns(el, { bold: false, italics: true, underline: false }),
            })
          );
        } else if (tag === 'pre') {
          paragraphs.push(
            new Paragraph({
              spacing: { after: 140 },
              children: [
                new TextRun({
                  text: el.textContent ?? '',
                  font: 'Consolas',
                  size: 20,
                }),
              ],
            })
          );
        } else {
          paragraphs.push(
            new Paragraph({
              spacing: { after: 160, line: 300 },
              children: this.extractRuns(el, { bold: false, italics: false, underline: false }),
            })
          );
        }
      }
    }

    const doc = new Document({
      styles: {
        default: {
          document: {
            run: {
              font: 'Georgia',
              size: 23, // 11.5pt
            },
          },
          heading1: {
            run: {
              font: 'Calibri',
              size: 32,
              bold: true,
              color: '18181B',
            },
          },
          heading2: {
            run: {
              font: 'Calibri',
              size: 28,
              bold: true,
              color: '18181B',
            },
          },
        },
      },
      sections: [
        {
          properties: {
            page: {
              margin: {
                top: 720,
                right: 840,
                bottom: 720,
                left: 840,
              },
            },
          },
          children: paragraphs,
        },
      ],
    });

    return Packer.toBlob(doc);
  }

  private extractRuns(node: Node, style: InlineStyleState): TextRun[] {
    const runs: TextRun[] = [];

    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent ?? '';
        if (text.length > 0) {
          runs.push(
            new TextRun({
              text,
              bold: style.bold || undefined,
              italics: style.italics || undefined,
              underline: style.underline ? {} : undefined,
              strike: style.strike || undefined,
              color: style.color || undefined,
            })
          );
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        const tag = el.tagName.toLowerCase();
        const cssWeight = el.style?.fontWeight ?? '';
        const cssDecor = el.style?.textDecoration || el.style?.textDecorationLine || '';
        const cssColor = el.style?.color ?? '';

        const isBold =
          style.bold ||
          tag === 'strong' ||
          tag === 'b' ||
          cssWeight === 'bold' ||
          Number(cssWeight) >= 600;
        const isItalic = style.italics || tag === 'em' || tag === 'i' || el.style?.fontStyle === 'italic';
        const isUnderline =
          style.underline || tag === 'u' || cssDecor.includes('underline');
        const isStrike =
          style.strike || tag === 'del' || tag === 's' || cssDecor.includes('line-through');

        let nextColor = style.color;
        if (tag === 'del' || cssColor.includes('220, 38, 38') || cssColor.toLowerCase() === '#dc2626') {
          nextColor = 'DC2626';
        } else if (tag === 'ins' || cssColor.includes('21, 128, 61') || cssColor.toLowerCase() === '#15803d') {
          nextColor = '15803D';
        }

        const nextStyle: InlineStyleState = {
          bold: isBold,
          italics: isItalic,
          underline: isUnderline,
          strike: isStrike,
          color: nextColor,
        };
        runs.push(...this.extractRuns(el, nextStyle));
      }
    }

    return runs;
  }
}

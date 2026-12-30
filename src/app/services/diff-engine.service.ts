import { Injectable } from '@angular/core';
import { Change, diffArrays } from 'diff';
import { DiffHunk, DiffSegment } from '../models/editor.models';

interface HtmlBlock {
  tag: 'h2' | 'p' | 'li';
  text: string;
  el: HTMLElement;
}

interface AlignedPair {
  sourceIndex: number | null;
  correctedIndex: number | null;
}

@Injectable({ providedIn: 'root' })
export class DiffEngineService {
  computeHunks(
    sourceHtml: string,
    correctedHtml: string,
    existingHunks: DiffHunk[] = []
  ): DiffHunk[] {
    const sourceBlocks = this.extractBlocks(sourceHtml);
    const correctedBlocks = this.extractBlocks(correctedHtml);
    const pairs = this.alignBlocks(sourceBlocks, correctedBlocks);

    const existingLookup = new Map<string, DiffHunk>();
    for (const h of existingHunks) {
      existingLookup.set(`${h.blockIndex}::${h.originalFragment}::${h.acceptedFragment}`, h);
    }

    const hunks: DiffHunk[] = [];
    let counter = 1;

    for (const pair of pairs) {
      if (pair.sourceIndex !== null && pair.correctedIndex !== null) {
        const srcBlock = sourceBlocks[pair.sourceIndex];
        const corBlock = correctedBlocks[pair.correctedIndex];
        if (srcBlock.text === corBlock.text) continue;

        const labelPrefix = this.blockLabel(srcBlock.tag, pair.sourceIndex);
        const blockHunks = this.diffSingleBlock(
          pair.sourceIndex,
          pair.correctedIndex,
          srcBlock.text,
          corBlock.text,
          labelPrefix,
          () => `hunk-${pair.sourceIndex}-${counter++}`
        );

        for (const hunk of blockHunks) {
          const prev = existingLookup.get(
            `${hunk.blockIndex}::${hunk.originalFragment}::${hunk.acceptedFragment}`
          );
          if (prev) {
            hunk.status = prev.status;
          }
          hunks.push(hunk);
        }
      } else if (pair.sourceIndex !== null) {
        const srcBlock = sourceBlocks[pair.sourceIndex];
        if (!srcBlock.text.trim()) continue;
        const hunk: DiffHunk = {
          id: `hunk-del-block-${pair.sourceIndex}-${counter++}`,
          blockIndex: pair.sourceIndex,
          sourceStart: 0,
          sourceEnd: srcBlock.text.length,
          sectionLabel: `${this.blockLabel(srcBlock.tag, pair.sourceIndex)} · Removed`,
          status: 'pending',
          kind: 'removed-block',
          blockTag: srcBlock.tag,
          originalFragment: srcBlock.text,
          acceptedFragment: srcBlock.text,
          segments: [{ type: 'removed', text: srcBlock.text }],
        };
        const prev = existingLookup.get(
          `${hunk.blockIndex}::${hunk.originalFragment}::${hunk.acceptedFragment}`
        );
        if (prev) hunk.status = prev.status;
        hunks.push(hunk);
      } else if (pair.correctedIndex !== null) {
        const corBlock = correctedBlocks[pair.correctedIndex];
        if (!corBlock.text.trim()) continue;
        const anchorBlockIdx = this.findNearestSourceAnchor(pairs, pair.correctedIndex);
        const hunk: DiffHunk = {
          id: `hunk-add-block-${pair.correctedIndex}-${counter++}`,
          blockIndex: anchorBlockIdx,
          sourceStart: 0,
          sourceEnd: 0,
          correctedBlockIndex: pair.correctedIndex,
          correctedStart: 0,
          correctedEnd: corBlock.text.length,
          sectionLabel: `${this.blockLabel(corBlock.tag, pair.correctedIndex)} · Added`,
          status: 'pending',
          kind: 'added-block',
          blockTag: corBlock.tag,
          originalFragment: corBlock.text,
          acceptedFragment: corBlock.text,
          segments: [{ type: 'added', text: corBlock.text }],
        };
        const prev = existingLookup.get(
          `${hunk.blockIndex}::${hunk.originalFragment}::${hunk.acceptedFragment}`
        );
        if (prev) hunk.status = prev.status;
        hunks.push(hunk);
      }
    }

    return hunks;
  }

  buildFinalHtml(sourceHtml: string, hunks: DiffHunk[], showTrackChanges: boolean): string {
    const parser = new DOMParser();
    const doc = parser.parseFromString(sourceHtml || '<p></p>', 'text/html');
    const blockEls = this.collectBlockElements(doc.body);

    const acceptedByBlock = new Map<number, DiffHunk[]>();
    const addedBlocksAfter = new Map<number, DiffHunk[]>();
    const removedBlocks = new Set<number>();

    for (const h of hunks) {
      if (h.status !== 'accepted') continue;
      if (h.kind === 'added-block') {
        const list = addedBlocksAfter.get(h.blockIndex) ?? [];
        list.push(h);
        addedBlocksAfter.set(h.blockIndex, list);
      } else if (h.kind === 'removed-block') {
        removedBlocks.add(h.blockIndex);
      } else {
        const list = acceptedByBlock.get(h.blockIndex) ?? [];
        list.push(h);
        acceptedByBlock.set(h.blockIndex, list);
      }
    }

    // Apply inline replacements in each block preserving surrounding formatting tags
    for (let idx = 0; idx < blockEls.length; idx++) {
      const el = blockEls[idx];
      if (removedBlocks.has(idx)) {
        if (showTrackChanges) {
          el.innerHTML = `<del>${this.escapeHtml(el.textContent ?? '')}</del>`;
        } else {
          el.setAttribute('data-remove-block', 'true');
        }
        continue;
      }

      const blockHunks = (acceptedByBlock.get(idx) ?? []).sort(
        (a, b) => b.sourceStart - a.sourceStart
      );
      for (const hunk of blockHunks) {
        const replacementHtml = showTrackChanges
          ? this.formatSegmentsHtml(hunk.segments)
          : this.escapeHtml(hunk.acceptedFragment);
        this.replaceRangeInElement(doc, el, hunk.sourceStart, hunk.sourceEnd, replacementHtml);
      }
    }

    // Remove deleted blocks cleanly when Track Changes is off
    for (const el of Array.from(doc.body.querySelectorAll('[data-remove-block="true"]'))) {
      el.remove();
    }

    // Insert accepted added blocks
    const prependAdded = addedBlocksAfter.get(-1) ?? [];
    for (const h of prependAdded.reverse()) {
      const newEl = this.createAddedBlockElement(doc, h, showTrackChanges);
      doc.body.insertBefore(newEl, doc.body.firstChild);
    }

    for (let idx = blockEls.length - 1; idx >= 0; idx--) {
      const added = addedBlocksAfter.get(idx);
      if (!added) continue;
      const anchorEl = blockEls[idx];
      const insertTarget = anchorEl.tagName.toLowerCase() === 'li' && anchorEl.parentElement
        ? anchorEl.parentElement
        : anchorEl;
      for (const h of added.reverse()) {
        const newEl = this.createAddedBlockElement(doc, h, showTrackChanges);
        insertTarget.parentElement?.insertBefore(newEl, insertTarget.nextSibling);
      }
    }

    return doc.body.innerHTML;
  }

  private diffSingleBlock(
    blockIndex: number,
    correctedBlockIndex: number,
    sourceText: string,
    correctedText: string,
    labelPrefix: string,
    nextId: () => string
  ): DiffHunk[] {
    const rawParts = this.diffUnicodeWords(sourceText, correctedText);
    const groups = this.groupDiffParts(rawParts);
    const result: DiffHunk[] = [];

    for (const group of groups) {
      let { sourceStart, sourceEnd, correctedStart, correctedEnd, segments } = group;

      // Anchor pure insertions/deletions onto an adjacent word so both Source & Corrected highlight cleanly
      const hasRemoved = segments.some((s) => s.type === 'removed');
      const hasAdded = segments.some((s) => s.type === 'added');

      if ((!hasRemoved && hasAdded) || (hasRemoved && !hasAdded)) {
        const after = sourceText.slice(sourceEnd);
        const nextWordMatch = after.match(/^(\s*\S+)/);
        if (nextWordMatch) {
          const anchor = nextWordMatch[1];
          sourceEnd += anchor.length;
          correctedEnd += anchor.length;
          segments = [...segments, { type: 'equal', text: anchor }];
        } else {
          const before = sourceText.slice(0, sourceStart);
          const prevWordMatch = before.match(/(\S+\s*)$/);
          if (prevWordMatch) {
            const anchor = prevWordMatch[1];
            sourceStart -= anchor.length;
            correctedStart -= anchor.length;
            segments = [{ type: 'equal', text: anchor }, ...segments];
          }
        }
      }

      const originalFragment = segments
        .filter((s) => s.type !== 'added')
        .map((s) => s.text)
        .join('');
      const acceptedFragment = segments
        .filter((s) => s.type !== 'removed')
        .map((s) => s.text)
        .join('');

      result.push({
        id: nextId(),
        blockIndex,
        sourceStart,
        sourceEnd,
        correctedBlockIndex,
        correctedStart,
        correctedEnd,
        sectionLabel: `${labelPrefix} · Edit`,
        status: 'pending',
        kind: 'inline',
        originalFragment,
        acceptedFragment,
        segments,
      });
    }

    return result;
  }

  /**
   * Tokenize words with Unicode letters and combining marks (`\p{L}\p{M}`) kept intact
   * so Indic/Tamil vowel signs never split from their base consonants during diffing.
   */
  private diffUnicodeWords(sourceText: string, correctedText: string): Change[] {
    const tokenize = (text: string): string[] =>
      text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu) ?? [];

    return diffArrays(tokenize(sourceText), tokenize(correctedText)).map((part) => ({
      value: part.value.join(''),
      added: part.added,
      removed: part.removed,
      count: part.value.length,
    }));
  }

  private groupDiffParts(parts: Change[]): Array<{
    sourceStart: number;
    sourceEnd: number;
    correctedStart: number;
    correctedEnd: number;
    segments: DiffSegment[];
  }> {
    const groups: Array<{
      sourceStart: number;
      sourceEnd: number;
      correctedStart: number;
      correctedEnd: number;
      segments: DiffSegment[];
    }> = [];
    let srcOffset = 0;
    let corOffset = 0;

    let current: {
      sourceStart: number;
      sourceEnd: number;
      correctedStart: number;
      correctedEnd: number;
      segments: DiffSegment[];
    } | null = null;

    const flush = () => {
      if (!current) return;
      current.segments = this.normalizeGroupSegments(current.segments);
      // Trim leading/trailing equal segments
      while (current.segments.length > 0 && current.segments[0].type === 'equal') {
        const first = current.segments.shift()!;
        current.sourceStart += first.text.length;
        current.correctedStart += first.text.length;
      }
      while (
        current.segments.length > 0 &&
        current.segments[current.segments.length - 1].type === 'equal'
      ) {
        const last = current.segments.pop()!;
        current.sourceEnd -= last.text.length;
        current.correctedEnd -= last.text.length;
      }
      if (current.segments.length > 0) {
        groups.push(current);
      }
      current = null;
    };

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part.added && !part.removed) {
        const isWhitespaceBridge =
          current !== null &&
          part.value.trim() === '' &&
          i + 1 < parts.length &&
          (parts[i + 1].added || parts[i + 1].removed);
        const isShortBridge =
          current !== null &&
          !isWhitespaceBridge &&
          part.value.trim().split(/\s+/).filter(Boolean).length <= 1 &&
          part.value.length <= 12 &&
          i + 1 < parts.length &&
          (parts[i + 1].added || parts[i + 1].removed);

        if (isWhitespaceBridge && current) {
          current.segments.push({ type: 'removed', text: part.value });
          current.segments.push({ type: 'added', text: part.value });
          current.sourceEnd += part.value.length;
          current.correctedEnd += part.value.length;
        } else if (isShortBridge && current) {
          current.segments.push({ type: 'equal', text: part.value });
          current.sourceEnd += part.value.length;
          current.correctedEnd += part.value.length;
        } else {
          flush();
        }
        srcOffset += part.value.length;
        corOffset += part.value.length;
      } else {
        if (!current) {
          current = {
            sourceStart: srcOffset,
            sourceEnd: srcOffset,
            correctedStart: corOffset,
            correctedEnd: corOffset,
            segments: [],
          };
        }
        if (part.removed) {
          current.segments.push({ type: 'removed', text: part.value });
          current.sourceEnd += part.value.length;
          srcOffset += part.value.length;
        } else if (part.added) {
          current.segments.push({ type: 'added', text: part.value });
          current.correctedEnd += part.value.length;
          corOffset += part.value.length;
        }
      }
    }

    flush();
    return groups;
  }

  private normalizeGroupSegments(segments: DiffSegment[]): DiffSegment[] {
    // Merge adjacent change segments between equal anchors so removed always precedes added
    const merged: DiffSegment[] = [];
    let remBuf = '';
    let addBuf = '';

    const flushChange = () => {
      if (!remBuf && !addBuf) return;
      let sharedTrailing = '';
      while (
        remBuf.length > 0 &&
        addBuf.length > 0 &&
        /\s/.test(remBuf[remBuf.length - 1]) &&
        remBuf[remBuf.length - 1] === addBuf[addBuf.length - 1]
      ) {
        sharedTrailing = remBuf[remBuf.length - 1] + sharedTrailing;
        remBuf = remBuf.slice(0, -1);
        addBuf = addBuf.slice(0, -1);
      }
      if (remBuf) merged.push({ type: 'removed', text: remBuf });
      if (addBuf) merged.push({ type: 'added', text: addBuf });
      if (sharedTrailing) merged.push({ type: 'equal', text: sharedTrailing });
      remBuf = '';
      addBuf = '';
    };

    for (const seg of segments) {
      if (seg.type === 'equal') {
        flushChange();
        merged.push(seg);
      } else if (seg.type === 'removed') {
        remBuf += seg.text;
      } else {
        addBuf += seg.text;
      }
    }
    flushChange();
    return merged;
  }

  private alignBlocks(sourceBlocks: HtmlBlock[], correctedBlocks: HtmlBlock[]): AlignedPair[] {
    if (sourceBlocks.length === correctedBlocks.length) {
      return sourceBlocks.map((_, idx) => ({ sourceIndex: idx, correctedIndex: idx }));
    }

    const srcKeys = sourceBlocks.map((b) => this.normalizeForAlign(b.text));
    const corKeys = correctedBlocks.map((b) => this.normalizeForAlign(b.text));
    const diff = diffArrays(srcKeys, corKeys);

    const pairs: AlignedPair[] = [];
    let sIdx = 0;
    let cIdx = 0;

    for (let i = 0; i < diff.length; i++) {
      const chunk = diff[i];
      if (!chunk.added && !chunk.removed) {
        for (let k = 0; k < chunk.count!; k++) {
          pairs.push({ sourceIndex: sIdx++, correctedIndex: cIdx++ });
        }
      } else if (chunk.removed && i + 1 < diff.length && diff[i + 1].added) {
        const nextChunk = diff[++i];
        const minLen = Math.min(chunk.count!, nextChunk.count!);
        for (let k = 0; k < minLen; k++) {
          pairs.push({ sourceIndex: sIdx++, correctedIndex: cIdx++ });
        }
        for (let k = minLen; k < chunk.count!; k++) {
          pairs.push({ sourceIndex: sIdx++, correctedIndex: null });
        }
        for (let k = minLen; k < nextChunk.count!; k++) {
          pairs.push({ sourceIndex: null, correctedIndex: cIdx++ });
        }
      } else if (chunk.removed) {
        for (let k = 0; k < chunk.count!; k++) {
          pairs.push({ sourceIndex: sIdx++, correctedIndex: null });
        }
      } else if (chunk.added) {
        for (let k = 0; k < chunk.count!; k++) {
          pairs.push({ sourceIndex: null, correctedIndex: cIdx++ });
        }
      }
    }

    return pairs;
  }

  private findNearestSourceAnchor(pairs: AlignedPair[], correctedIdx: number): number {
    let lastSource = -1;
    for (const p of pairs) {
      if (p.sourceIndex !== null) lastSource = p.sourceIndex;
      if (p.correctedIndex === correctedIdx) return lastSource;
    }
    return lastSource;
  }

  private extractBlocks(html: string): HtmlBlock[] {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html || '', 'text/html');
    return this.collectBlockElements(doc.body).map((el) => {
      const tagName = el.tagName.toLowerCase();
      const tag: 'h2' | 'p' | 'li' =
        tagName === 'h1' || tagName === 'h2' || tagName === 'h3'
          ? 'h2'
          : tagName === 'li'
            ? 'li'
            : 'p';
      return { tag, text: el.textContent ?? '', el };
    });
  }

  private collectBlockElements(root: HTMLElement): HTMLElement[] {
    const blocks: HTMLElement[] = [];
    for (const child of Array.from(root.children) as HTMLElement[]) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'ul' || tag === 'ol') {
        for (const li of Array.from(child.querySelectorAll('li')) as HTMLElement[]) {
          if ((li.textContent ?? '').trim().length > 0) {
            blocks.push(li);
          }
        }
      } else if (
        tag === 'h1' ||
        tag === 'h2' ||
        tag === 'h3' ||
        tag === 'p' ||
        tag === 'li' ||
        tag === 'pre'
      ) {
        if ((child.textContent ?? '').trim().length > 0) {
          blocks.push(child);
        }
      } else {
        blocks.push(...this.collectBlockElements(child));
      }
    }
    return blocks;
  }

  private replaceRangeInElement(
    doc: Document,
    blockEl: HTMLElement,
    startOffset: number,
    endOffset: number,
    replacementHtml: string
  ): void {
    const walker = doc.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
    const segments: { node: Text; start: number; end: number }[] = [];
    let offset = 0;

    let current = walker.nextNode();
    while (current) {
      const textNode = current as Text;
      const len = textNode.nodeValue?.length ?? 0;
      if (len > 0) {
        segments.push({ node: textNode, start: offset, end: offset + len });
        offset += len;
      }
      current = walker.nextNode();
    }

    if (segments.length === 0) return;

    const firstHitIdx = segments.findIndex((s) => s.end > startOffset);
    if (firstHitIdx === -1) return;

    // Split text boundaries and collect nodes to replace
    const range = doc.createRange();
    const startSeg = segments[firstHitIdx];
    const localStart = Math.max(0, startOffset - startSeg.start);

    let endSeg = startSeg;
    for (const seg of segments) {
      if (seg.start < endOffset && seg.end >= endOffset) {
        endSeg = seg;
        break;
      }
      if (seg.end <= endOffset) {
        endSeg = seg;
      }
    }
    const localEnd = Math.min(endSeg.node.length, Math.max(0, endOffset - endSeg.start));

    range.setStart(startSeg.node, localStart);
    range.setEnd(endSeg.node, localEnd);
    range.deleteContents();

    const temp = doc.createElement('span');
    temp.innerHTML = replacementHtml;
    const frag = doc.createDocumentFragment();
    while (temp.firstChild) {
      frag.appendChild(temp.firstChild);
    }
    range.insertNode(frag);
  }

  private createAddedBlockElement(
    doc: Document,
    hunk: DiffHunk,
    showTrackChanges: boolean
  ): HTMLElement {
    const tag = hunk.blockTag === 'h2' ? 'h2' : 'p';
    const el = doc.createElement(tag);
    el.innerHTML = showTrackChanges
      ? `<ins>${this.escapeHtml(hunk.acceptedFragment)}</ins>`
      : this.escapeHtml(hunk.acceptedFragment);
    return el;
  }

  private formatSegmentsHtml(segments: DiffSegment[]): string {
    return segments
      .map((seg, idx) => {
        const escaped = this.escapeHtml(seg.text);
        if (seg.type === 'removed') {
          return `<del>${escaped}</del>`;
        }
        if (seg.type === 'added') {
          const prev = segments[idx - 1];
          const needsSpace =
            prev &&
            prev.type === 'removed' &&
            !/\s$/.test(prev.text) &&
            !/^\s/.test(seg.text);
          return `${needsSpace ? ' ' : ''}<ins>${escaped}</ins>`;
        }
        return escaped;
      })
      .join('');
  }

  private blockLabel(tag: 'h2' | 'p' | 'li', index: number): string {
    const num = index + 1;
    if (tag === 'h2') return `Heading ${num}`;
    if (tag === 'li') return `Bullet ${num}`;
    return `Paragraph ${num}`;
  }

  private normalizeForAlign(text: string): string {
    // Coarsen to first ~5 words so minor phrasing edits still align blocks
    return text.toLowerCase().trim().split(/\s+/).slice(0, 5).join(' ');
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}

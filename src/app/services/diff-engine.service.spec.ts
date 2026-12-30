import { TestBed } from '@angular/core/testing';
import { DiffEngineService } from './diff-engine.service';

describe('DiffEngineService', () => {
  let service: DiffEngineService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(DiffEngineService);
  });

  it('computes word-level diff hunks and preserves existing decisions', () => {
    const src = '<h2>Summary</h2><p>Our division <strong>achieved record readership</strong> today.</p>';
    const cor = '<h2>Summary</h2><p>Our division <strong>delivered record readership</strong> today.</p>';

    const hunks = service.computeHunks(src, cor);
    expect(hunks.length).toBe(1);
    expect(hunks[0].originalFragment).toBe('achieved');
    expect(hunks[0].acceptedFragment).toBe('delivered');

    hunks[0].status = 'accepted';
    const recomputed = service.computeHunks(src, cor, hunks);
    expect(recomputed[0].status).toBe('accepted');
  });

  it('merges accepted changes with tracked markup and clean output while preserving formatting', () => {
    const src = '<p>Our division <strong>achieved record readership</strong> today.</p>';
    const cor = '<p>Our division <strong>delivered record readership</strong> today.</p>';

    const hunks = service.computeHunks(src, cor);
    hunks[0].status = 'accepted';

    const withMarkup = service.buildFinalHtml(src, hunks, true);
    expect(withMarkup).toContain('<strong>');
    expect(withMarkup).toContain('<del>achieved</del>');
    expect(withMarkup).toContain('<ins>delivered</ins>');

    const clean = service.buildFinalHtml(src, hunks, false);
    expect(clean).toContain('<strong>delivered record readership</strong>');
    expect(clean).not.toContain('<del>');
    expect(clean).not.toContain('<ins>');
  });

  it('orders removed before added when punctuation replaces a word', () => {
    const src = '<p>Revenue grew by <strong>14.2 percent year-over-year</strong>.</p>';
    const cor = '<p>Revenue grew by <strong>14.2% year-over-year</strong>.</p>';

    const hunks = service.computeHunks(src, cor);
    expect(hunks.length).toBe(1);
    expect(hunks[0].segments[0]).toEqual({ type: 'removed', text: ' percent' });
    expect(hunks[0].segments[1]).toEqual({ type: 'added', text: '%' });

    hunks[0].status = 'accepted';
    const clean = service.buildFinalHtml(src, hunks, false);
    expect(clean).toContain('<strong>14.2% year-over-year</strong>');
  });

  it('tracks exact blockIndex and character offsets for repeated words across paragraphs', () => {
    const src = '<p>First delays here.</p><p>Second delays and more delays.</p>';
    const cor = '<p>First delays here.</p><p>Second delays and minor delays.</p>';

    const hunks = service.computeHunks(src, cor);
    expect(hunks.length).toBe(1);
    expect(hunks[0].blockIndex).toBe(1);
    expect(hunks[0].correctedBlockIndex).toBe(1);
    expect(hunks[0].originalFragment).toBe('more');
    expect(hunks[0].acceptedFragment).toBe('minor');
    expect('Second delays and more delays.'.slice(hunks[0].sourceStart, hunks[0].sourceEnd)).toBe('more');
    expect('Second delays and minor delays.'.slice(hunks[0].correctedStart!, hunks[0].correctedEnd!)).toBe('minor');
  });
});

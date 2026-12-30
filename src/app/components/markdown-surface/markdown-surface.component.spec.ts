import { TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { providePrimeNG } from 'primeng/config';
import Aura from '@primeuix/themes/aura';
import { MarkdownSurfaceComponent } from './markdown-surface.component';

describe('MarkdownSurfaceComponent (Find & Replace)', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MarkdownSurfaceComponent],
      providers: [providePrimeNG({ theme: { preset: Aura } })],
    }).compileComponents();
  });

  it('supports Find only (no Replace controls) when editable is false (Source Text)', () => {
    const fixture = TestBed.createComponent(MarkdownSurfaceComponent);
    const comp = fixture.componentInstance;
    comp.editable = false;
    comp.surfaceLabel = 'Source Text';
    comp.htmlContent = '<p>Alpha beta alpha gamma Alpha.</p>';
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const findBtn = el.querySelector('button.find-toggle-btn') as HTMLButtonElement;
    expect(findBtn).not.toBeNull();
    expect(findBtn.getAttribute('aria-label')).toBe('Find in text');
    expect(findBtn.textContent?.trim()).toBe('');

    comp.openFind(false);
    comp.onFindQueryChange('alpha');
    fixture.detectChanges();

    expect(comp.findDialogTitle).toBe('Find — Source Text');
    expect(comp.matchCount()).toBe(3);
    expect(comp.activeMatchIndex()).toBe(0);
    comp.stepFindMatch(1);
    expect(comp.activeMatchIndex()).toBe(1);

    // Case-sensitive mode matches only exact lowercase "alpha"
    comp.toggleCaseSensitive();
    expect(comp.matchCount()).toBe(1);

    // Replace must be disabled/no-op in read-only mode
    expect(document.body.querySelector('input[aria-label="Replace text"]')).toBeNull();
    expect(comp.replaceCurrentMatch()).toBe(false);
    expect(comp.replaceAllMatches()).toBe(0);
    comp.closeFind();
    fixture.detectChanges();
  });

  it('supports Find & Replace and Replace All in editable mode (Corrected / Final Page)', () => {
    const fixture = TestBed.createComponent(MarkdownSurfaceComponent);
    const comp = fixture.componentInstance;
    comp.editable = true;
    comp.surfaceLabel = 'Corrected Text';
    comp.htmlContent = '<p>வணக்கம் <strong>நண்பா</strong>. வணக்கம் உலகம்.</p>';
    fixture.detectChanges();

    const emitted: string[] = [];
    comp.htmlEdited.subscribe((html) => emitted.push(html));

    comp.openFind(true);
    fixture.detectChanges();

    expect(comp.findDialogTitle).toBe('Find & Replace — Corrected Text');
    expect(document.body.querySelector('input[aria-label="Replace text"]')).not.toBeNull();

    comp.onFindQueryChange('வணக்கம்');
    expect(comp.matchCount()).toBe(2);

    comp.replaceQuery.set('நல்வரவு');
    expect(comp.replaceCurrentMatch()).toBe(true);
    expect(emitted[emitted.length - 1]).toContain('நல்வரவு <strong>நண்பா</strong>. வணக்கம் உலகம்.');

    // Simulate parent updating htmlContent after first replace, then Replace All remaining
    comp.htmlContent = emitted[emitted.length - 1];
    comp.ngOnChanges({
      htmlContent: new SimpleChange('', comp.htmlContent, false),
    });

    comp.onFindQueryChange('நண்பா');
    comp.replaceQuery.set('சகோதரா');
    expect(comp.replaceAllMatches()).toBe(1);
    expect(emitted[emitted.length - 1]).toContain('<strong>சகோதரா</strong>');
    comp.closeFind();
    fixture.detectChanges();
  });
});

import { TestBed } from '@angular/core/testing';
import { providePrimeNG } from 'primeng/config';
import Aura from '@primeuix/themes/aura';
import { MessageService } from 'primeng/api';
import { App } from './app';
import { AppStateService } from './services/app-state.service';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        providePrimeNG({
          theme: {
            preset: Aura,
          },
        }),
        MessageService,
      ],
    }).compileComponents();
  });

  it('should create the app with empty initial workspaces', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance).toBeTruthy();
    expect(compiled.textContent).toContain('DiffWorkbench');
    expect(compiled.textContent).toContain('Start Proofreading');
  });

  it('should render live Markdown three-column workbench when a workspace exists', async () => {
    const fixture = TestBed.createComponent(App);
    const state = TestBed.inject(AppStateService);
    state.addWorkspace('Editorial');
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('Corrected Text');
    expect(compiled.textContent).toContain('Source Text');
    expect(compiled.textContent).toContain('Diff Review');
    expect(compiled.textContent).toContain('Final Page');
  });

  it('should track and cycle page workflow status (pending, in_progress, complete)', () => {
    const fixture = TestBed.createComponent(App);
    const state = TestBed.inject(AppStateService);
    state.addWorkspace('Editorial');
    fixture.detectChanges();

    const page = state.activePage()!;
    expect(page.status).toBe('pending');
    expect(fixture.nativeElement.textContent).toContain('0/1');

    state.updateActivePageCorrected('<h1>Untitled Page</h1><p>Updated proofread text.</p>');
    expect(state.activePage()?.status).toBe('in_progress');

    state.setActivePageStatus('complete');
    fixture.detectChanges();
    expect(state.activePage()?.status).toBe('complete');
    expect(fixture.nativeElement.textContent).toContain('1/1');

    state.updateActivePageCorrected('<h1>Untitled Page</h1><p>Minor typo tweak.</p>');
    expect(state.activePage()?.status).toBe('complete');

    expect(state.cyclePageStatus(page.id)).toBe('pending');
    expect(state.cyclePageStatus(page.id)).toBe('in_progress');
    expect(state.cyclePageStatus(page.id)).toBe('complete');
  });

  it('should support page navigation, renaming, deletion, and Markdown export', () => {
    const fixture = TestBed.createComponent(App);
    const state = TestBed.inject(AppStateService);
    state.addWorkspace('Books');
    const wsId = state.activeWorkspaceId();
    const projId = state.activeProjectId();
    const page1Id = state.activePageId();

    state.addPage(wsId, projId, 'Chapter Two');
    const page2Id = state.activePageId();
    expect(state.activePagePosition()).toEqual({ index: 2, total: 2, hasPrev: true, hasNext: false });

    expect(state.goToAdjacentPage(-1)).toBe(true);
    expect(state.activePageId()).toBe(page1Id);

    state.setPageStatus(page1Id, 'complete');
    expect(state.goToNextPendingPage()).toBe(true);
    expect(state.activePageId()).toBe(page2Id);

    state.renameProject(wsId, projId, 'Edited Manuscript');
    state.renamePage(page2Id, 'Chapter 2 Revised');
    expect(state.activeProject()?.name).toBe('Edited Manuscript');
    expect(state.activePage()?.title).toBe('Chapter 2 Revised');

    const mdExport = state.exportActiveProjectMarkdown();
    expect(mdExport?.fileName).toBe('Edited Manuscript_corrected.md');
    expect(mdExport?.content).toContain('---');

    state.deletePage(wsId, projId, page2Id);
    expect(state.activeProject()?.pages.length).toBe(1);
    expect(state.activePageId()).toBe(page1Id);
    fixture.detectChanges();
  });
});

import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { AppStateService } from './app-state.service';

describe('AppStateService', () => {
  it('exports and imports a portable local JSON backup roundtrip', () => {
    TestBed.configureTestingModule({});
    const appState = TestBed.inject(AppStateService);

    appState.applySyncedState({
      workspaces: [
        {
          id: 'ws-bkp',
          name: 'Backup Workspace',
          projects: [
            {
              id: 'proj-bkp',
              name: 'Draft.md',
              pages: [
                {
                  id: 'pg-bkp',
                  title: 'Backed Up Page',
                  pageNumber: 1,
                  status: 'in_progress',
                  updatedAt: 7000,
                  sourceOrigin: 'MD',
                  sourceHtml: '<p>source</p>',
                  correctedHtml: '<p>corrected</p>',
                  hunks: [],
                },
              ],
            },
          ],
        },
      ],
      activeWorkspaceId: 'ws-bkp',
      activeProjectId: 'proj-bkp',
      activePageId: 'pg-bkp',
      darkMode: true,
      showFinalTrackChanges: true,
    });

    const exported = appState.exportLocalBackupJson();
    expect(exported.fileName).toMatch(/^diffworkbench-backup-\d{4}-\d{2}-\d{2}\.json$/);

    appState.applySyncedState({
      workspaces: [],
      activeWorkspaceId: '',
      activeProjectId: '',
      activePageId: '',
      darkMode: true,
      showFinalTrackChanges: true,
    });
    expect(appState.workspaces().length).toBe(0);

    const restored = appState.importLocalBackupJson(exported.content);
    expect(restored.ok).toBe(true);
    expect(restored.workspaces).toBe(1);
    expect(restored.pages).toBe(1);
    expect(appState.workspaces()[0].name).toBe('Backup Workspace');
  });

  it('steps, clamps, and resets zoom factor cleanly', () => {
    localStorage.removeItem('diffworkbench.zoomFactor');
    TestBed.configureTestingModule({});
    const appState = TestBed.inject(AppStateService);

    appState.resetZoom();
    expect(appState.zoomFactor()).toBe(1);
    expect(appState.zoomPercent()).toBe(100);

    appState.zoomIn();
    expect(appState.zoomPercent()).toBe(110);
    expect(document.documentElement.classList.contains('app-css-zoom')).toBe(true);

    appState.zoomOut();
    appState.zoomOut();
    expect(appState.zoomPercent()).toBe(90);

    appState.setZoom(3.5);
    expect(appState.zoomFactor()).toBe(2);

    appState.setZoom(0.1);
    expect(appState.zoomFactor()).toBe(0.5);

    appState.resetZoom();
    expect(appState.zoomFactor()).toBe(1);
    expect(document.documentElement.classList.contains('app-css-zoom')).toBe(false);
  });
});

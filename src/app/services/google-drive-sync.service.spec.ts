import { TestBed } from '@angular/core/testing';
import { GoogleDriveSyncService } from './google-drive-sync.service';
import { EditorPage, PersistedAppState } from '../models/editor.models';

function makePage(id: string, title: string, updatedAt: number, status: EditorPage['status'] = 'pending'): EditorPage {
  return {
    id,
    title,
    pageNumber: 1,
    status,
    updatedAt,
    sourceOrigin: 'MD',
    sourceHtml: `<p>${title} source</p>`,
    correctedHtml: `<p>${title} corrected</p>`,
    hunks: [],
  };
}

describe('GoogleDriveSyncService', () => {
  let service: GoogleDriveSyncService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(GoogleDriveSyncService);
  });

  it('merges multi-device workspaces and pages keeping the newest page edit per page', () => {
    const localState: PersistedAppState = {
      workspaces: [
        {
          id: 'ws-1',
          name: 'Book',
          projects: [
            {
              id: 'proj-1',
              name: 'Manuscript',
              pages: [
                makePage('pg-1', 'Chapter 1 (Local newer)', 2000, 'complete'),
                makePage('pg-2', 'Chapter 2 (Remote newer)', 1000, 'pending'),
              ],
            },
          ],
        },
      ],
      activeWorkspaceId: 'ws-1',
      activeProjectId: 'proj-1',
      activePageId: 'pg-1',
      darkMode: true,
      showFinalTrackChanges: true,
    };

    const remoteState: PersistedAppState = {
      workspaces: [
        {
          id: 'ws-1',
          name: 'Book',
          projects: [
            {
              id: 'proj-1',
              name: 'Manuscript',
              pages: [
                makePage('pg-1', 'Chapter 1 (Older remote)', 1500, 'in_progress'),
                makePage('pg-2', 'Chapter 2 (Updated on laptop)', 3000, 'complete'),
                makePage('pg-3', 'Chapter 3 (Added on laptop)', 3500, 'in_progress'),
              ],
            },
          ],
        },
        {
          id: 'ws-2',
          name: 'Articles (Added on Web)',
          projects: [
            {
              id: 'proj-2',
              name: 'Blog.md',
              pages: [makePage('pg-4', 'Post 1', 4000, 'pending')],
            },
          ],
        },
      ],
      activeWorkspaceId: 'ws-2',
      activeProjectId: 'proj-2',
      activePageId: 'pg-4',
      darkMode: false,
      showFinalTrackChanges: true,
    };

    const { merged, stats } = service.mergeStates(localState, remoteState);
    expect(stats.addedWorkspaces).toBe(1);
    expect(stats.addedPages).toBe(2);
    expect(stats.updatedFromRemote).toBe(1);
    expect(stats.keptLocal).toBe(1);

    expect(merged.workspaces.length).toBe(2);
    const mergedPages = merged.workspaces[0].projects[0].pages;
    expect(mergedPages.length).toBe(3);
    expect(mergedPages.find((p) => p.id === 'pg-1')?.title).toBe('Chapter 1 (Local newer)');
    expect(mergedPages.find((p) => p.id === 'pg-2')?.title).toBe('Chapter 2 (Updated on laptop)');
    expect(mergedPages.find((p) => p.id === 'pg-2')?.status).toBe('complete');
    expect(mergedPages.find((p) => p.id === 'pg-3')?.title).toBe('Chapter 3 (Added on laptop)');
  });
});

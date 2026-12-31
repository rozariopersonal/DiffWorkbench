import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleDriveSyncService } from './google-drive-sync.service';
import { AppStateService } from './app-state.service';
import {
  DriveSyncEnvelope,
  ElectronBridge,
  EditorPage,
  PersistedAppState,
} from '../models/editor.models';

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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('GoogleDriveSyncService', () => {
  let service: GoogleDriveSyncService;
  let appState: AppStateService;
  const originalElectronAPI = window.electronAPI;

  beforeEach(() => {
    localStorage.clear();
    delete window.electronAPI;
    TestBed.configureTestingModule({});
    appState = TestBed.inject(AppStateService);
    service = TestBed.inject(GoogleDriveSyncService);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    if (originalElectronAPI) {
      window.electronAPI = originalElectronAPI;
    } else {
      delete window.electronAPI;
    }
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

  function installElectronBridge(overrides: Partial<ElectronBridge> = {}): ElectronBridge {
    const bridge = {
      isElectron: true,
      loadState: vi.fn().mockResolvedValue(null),
      saveState: vi.fn().mockResolvedValue(undefined),
      importDocx: vi.fn().mockResolvedValue(null),
      exportDocx: vi.fn().mockResolvedValue(false),
      driveLoadConfig: vi.fn().mockResolvedValue({
        clientId: 'client-123.apps.googleusercontent.com',
        hasClientSecret: false,
        autoSync: false,
        connected: true,
        email: 'writer@example.com',
      }),
      driveSaveSettings: vi.fn().mockResolvedValue({ ok: true }),
      driveSignIn: vi.fn().mockResolvedValue({ ok: true, email: 'writer@example.com' }),
      driveGetToken: vi.fn().mockResolvedValue({ ok: true, accessToken: 'tok-abc' }),
      driveSignOut: vi.fn().mockResolvedValue({ ok: true }),
      ...overrides,
    } as unknown as ElectronBridge;
    window.electronAPI = bridge;
    return bridge;
  }

  it('validates Client ID on signIn and delegates Electron PKCE signIn and signOut', async () => {
    const emptyOk = await service.signIn('   ');
    expect(emptyOk).toBe(false);
    expect(service.lastError()).toContain('Google OAuth Client ID');
    expect(service.statusText()).toBe('Error');

    const bridge = installElectronBridge();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ files: [] }))
    );

    const ok = await service.signIn('client-123.apps.googleusercontent.com', 'sec-1');
    expect(ok).toBe(true);
    expect(bridge.driveSaveSettings).toHaveBeenCalledWith({
      clientId: 'client-123.apps.googleusercontent.com',
      clientSecret: 'sec-1',
      autoSync: false,
    });
    expect(bridge.driveSignIn).toHaveBeenCalledWith({
      clientId: 'client-123.apps.googleusercontent.com',
      clientSecret: 'sec-1',
    });
    expect(service.connected()).toBe(true);
    expect(service.email()).toBe('writer@example.com');
    expect(service.statusText()).toBe('Ready');

    await service.signOut();
    expect(bridge.driveSignOut).toHaveBeenCalled();
    expect(service.connected()).toBe(false);
    expect(service.email()).toBe('');
    expect(service.statusText()).toBe('Disconnected');
  });

  it('creates DiffWorkbench folder and uploads multipart sync JSON on pushNow', async () => {
    installElectronBridge();
    appState.applySyncedState({
      workspaces: [
        {
          id: 'ws-local',
          name: 'Book',
          projects: [
            {
              id: 'proj-local',
              name: 'Doc.md',
              pages: [makePage('pg-local', 'Intro', 5000, 'in_progress')],
            },
          ],
        },
      ],
      activeWorkspaceId: 'ws-local',
      activeProjectId: 'proj-local',
      activePageId: 'pg-local',
      darkMode: true,
      showFinalTrackChanges: true,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('mimeType%3D\'application%2Fvnd.google-apps.folder\'') || url.includes('application%2Fvnd.google-apps.folder')) {
        return jsonResponse({ files: [] });
      }
      if (url === 'https://www.googleapis.com/drive/v3/files?fields=id' && init?.method === 'POST') {
        return jsonResponse({ id: 'folder-1' });
      }
      if (url.includes('in+parents') || url.includes('diffworkbench-sync.json')) {
        return jsonResponse({ files: [] });
      }
      if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart') && init?.method === 'POST') {
        const rawBody = String(init.body || '');
        expect(rawBody).toContain('"parents":["folder-1"]');
        expect(rawBody).toContain('Intro');
        return jsonResponse({
          id: 'file-1',
          name: 'diffworkbench-sync.json',
          modifiedTime: '2026-12-31T01:00:00.000Z',
          size: '512',
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const ok = await service.pushNow();
    expect(ok).toBe(true);
    expect(service.statusText()).toBe('Synced');
    expect(service.remoteMetadata()?.fileId).toBe('file-1');
    expect(service.remoteSummary()?.pages).toBe(1);
    expect(service.lastSyncedAt()).toBeTruthy();
  });

  it('downloads remote backup, merges per-page timestamps, and uploads merged snapshot in syncSmart', async () => {
    installElectronBridge();
    appState.applySyncedState({
      workspaces: [
        {
          id: 'ws-1',
          name: 'WOEL',
          projects: [
            {
              id: 'proj-1',
              name: 'January',
              pages: [
                makePage('pg-1', 'Page 1 Local Newer', 5000, 'complete'),
                makePage('pg-2', 'Page 2 Stale Local', 1000, 'pending'),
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
    });

    const remoteEnvelope: DriveSyncEnvelope = {
      schemaVersion: 1,
      exportedAt: 6000,
      deviceName: 'Windows Desktop',
      appVersion: '2.1.0',
      state: {
        workspaces: [
          {
            id: 'ws-1',
            name: 'WOEL',
            projects: [
              {
                id: 'proj-1',
                name: 'January',
                pages: [
                  makePage('pg-1', 'Page 1 Remote Older', 2000, 'pending'),
                  makePage('pg-2', 'Page 2 Edited on Laptop', 6000, 'complete'),
                  makePage('pg-3', 'Page 3 Added on Laptop', 6500, 'in_progress'),
                ],
              },
            ],
          },
        ],
        activeWorkspaceId: 'ws-1',
        activeProjectId: 'proj-1',
        activePageId: 'pg-2',
        darkMode: true,
        showFinalTrackChanges: true,
      },
    };

    let uploadedPayload = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('application%2Fvnd.google-apps.folder')) {
          return jsonResponse({ files: [{ id: 'folder-1', name: 'DiffWorkbench' }] });
        }
        if (url.includes('diffworkbench-sync.json')) {
          return jsonResponse({
            files: [{ id: 'file-1', name: 'diffworkbench-sync.json', modifiedTime: '2026-12-31T01:05:00.000Z', size: '1024' }],
          });
        }
        if (url === 'https://www.googleapis.com/drive/v3/files/file-1?alt=media') {
          return jsonResponse(remoteEnvelope);
        }
        if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files/file-1?uploadType=multipart') && init?.method === 'PATCH') {
          uploadedPayload = String(init.body || '');
          return jsonResponse({
            id: 'file-1',
            name: 'diffworkbench-sync.json',
            modifiedTime: '2026-12-31T01:06:00.000Z',
            size: '1280',
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      })
    );

    const res = await service.syncSmart();
    expect(res.ok).toBe(true);
    expect(res.stats?.keptLocal).toBe(1);
    expect(res.stats?.updatedFromRemote).toBe(1);
    expect(res.stats?.addedPages).toBe(1);

    const mergedPages = appState.workspaces()[0].projects[0].pages;
    expect(mergedPages.map((p) => p.title)).toEqual([
      'Page 1 Local Newer',
      'Page 2 Edited on Laptop',
      'Page 3 Added on Laptop',
    ]);
    expect(uploadedPayload).toContain('Page 1 Local Newer');
    expect(uploadedPayload).toContain('Page 2 Edited on Laptop');
    expect(uploadedPayload).toContain('Page 3 Added on Laptop');
  });

  it('restores remote state via restoreFromDrive while preserving local darkMode', async () => {
    installElectronBridge();
    appState.applySyncedState({
      workspaces: [],
      activeWorkspaceId: '',
      activeProjectId: '',
      activePageId: '',
      darkMode: true,
      showFinalTrackChanges: true,
    });

    const remoteEnvelope: DriveSyncEnvelope = {
      schemaVersion: 1,
      exportedAt: 9000,
      deviceName: 'Web',
      appVersion: '2.1.0',
      state: {
        workspaces: [
          {
            id: 'ws-remote',
            name: 'Restored Workspace',
            projects: [
              {
                id: 'proj-remote',
                name: 'Restored.md',
                pages: [makePage('pg-r1', 'Restored Page', 9000, 'complete')],
              },
            ],
          },
        ],
        activeWorkspaceId: 'ws-remote',
        activeProjectId: 'proj-remote',
        activePageId: 'pg-r1',
        darkMode: false,
        showFinalTrackChanges: false,
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('application%2Fvnd.google-apps.folder')) {
          return jsonResponse({ files: [{ id: 'folder-1', name: 'DiffWorkbench' }] });
        }
        if (url.includes('diffworkbench-sync.json')) {
          return jsonResponse({
            files: [{ id: 'file-1', name: 'diffworkbench-sync.json', modifiedTime: '2026-12-31T01:10:00.000Z', size: '900' }],
          });
        }
        if (url === 'https://www.googleapis.com/drive/v3/files/file-1?alt=media') {
          return jsonResponse(remoteEnvelope);
        }
        throw new Error(`Unexpected fetch: ${url}`);
      })
    );

    const ok = await service.restoreFromDrive();
    expect(ok).toBe(true);
    expect(appState.workspaces().length).toBe(1);
    expect(appState.workspaces()[0].name).toBe('Restored Workspace');
    expect(appState.darkMode()).toBe(true);
    expect(service.statusText()).toBe('Synced');
  });

  it('respects deletion tombstones during mergeStates so deleted pages are not resurrected', () => {
    const localState: PersistedAppState = {
      workspaces: [
        {
          id: 'ws-1',
          name: 'Book',
          projects: [
            {
              id: 'proj-1',
              name: 'Manuscript',
              pages: [makePage('pg-keep', 'Keep Me', 2000, 'complete')],
            },
          ],
        },
      ],
      activeWorkspaceId: 'ws-1',
      activeProjectId: 'proj-1',
      activePageId: 'pg-keep',
      darkMode: true,
      showFinalTrackChanges: true,
      deletedPageIds: { 'pg-deleted': 5000 },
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
                makePage('pg-keep', 'Keep Me', 1500, 'pending'),
                makePage('pg-deleted', 'Old Deleted Page', 3000, 'pending'),
              ],
            },
          ],
        },
      ],
      activeWorkspaceId: 'ws-1',
      activeProjectId: 'proj-1',
      activePageId: 'pg-deleted',
      darkMode: true,
      showFinalTrackChanges: true,
    };

    const { merged, stats } = service.mergeStates(localState, remoteState);
    const pages = merged.workspaces[0].projects[0].pages;
    expect(pages.map((p) => p.id)).toEqual(['pg-keep']);
    expect(stats.addedPages).toBe(0);
    expect(merged.deletedPageIds?.['pg-deleted']).toBe(5000);
  });

  it('exports and imports a portable local JSON backup roundtrip', () => {
    appState.applySyncedState({
      workspaces: [
        {
          id: 'ws-bkp',
          name: 'Backup Workspace',
          projects: [
            {
              id: 'proj-bkp',
              name: 'Draft.md',
              pages: [makePage('pg-bkp', 'Backed Up Page', 7000, 'in_progress')],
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
});

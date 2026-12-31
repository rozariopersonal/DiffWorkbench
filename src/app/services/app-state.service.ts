import { Injectable, computed, effect, inject, signal } from '@angular/core';
import {
  DiffStatus,
  EditorPage,
  EditorProject,
  EditorWorkspace,
  PageStatus,
  PersistedAppState,
} from '../models/editor.models';
import { DiffEngineService } from './diff-engine.service';
import { DocxCodecService } from './docx-codec.service';
import { MarkdownCodecService } from './markdown-codec.service';
import { PersistenceService } from './persistence.service';

@Injectable({ providedIn: 'root' })
export class AppStateService {
  private readonly diffEngine = inject(DiffEngineService);
  private readonly docxCodec = inject(DocxCodecService);
  private readonly markdownCodec = inject(MarkdownCodecService);
  private readonly persistence = inject(PersistenceService);

  readonly workspaces = signal<EditorWorkspace[]>([]);
  readonly activeWorkspaceId = signal<string>('');
  readonly activeProjectId = signal<string>('');
  readonly activePageId = signal<string>('');
  readonly darkMode = signal<boolean>(true);
  readonly sidebarCollapsed = signal<boolean>(false);
  readonly showFinalTrackChanges = signal<boolean>(true);
  readonly commandPaletteOpen = signal<boolean>(false);
  readonly autoCompleteOnResolve = signal<boolean>(true);
  readonly deletedWorkspaceIds = signal<Record<string, number>>({});
  readonly deletedProjectIds = signal<Record<string, number>>({});
  readonly deletedPageIds = signal<Record<string, number>>({});
  readonly lastLocalMutationAt = signal<number>(0);
  readonly hydrated = signal<boolean>(false);
  readonly zoomFactor = signal<number>(this.loadInitialZoomFactor());
  readonly zoomPercent = computed(() => Math.round(this.zoomFactor() * 100));
  readonly appVersion = '2.2.1';
  readonly storageLabel = computed(() =>
    this.persistence.isElectron ? 'SQLite Local DB' : 'IndexedDB Local Persistence'
  );

  private static readonly ZOOM_STORAGE_KEY = 'diffworkbench.zoomFactor';
  private static readonly ZOOM_MIN = 0.5;
  private static readonly ZOOM_MAX = 2.0;
  private static readonly ZOOM_STEP = 0.1;

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    document.documentElement.classList.toggle('app-dark', this.darkMode());
    this.applyZoom(this.zoomFactor());
    void this.hydrateFromPersistence();

    effect(() => {
      if (!this.hydrated()) return;
      const snapshot: PersistedAppState = {
        workspaces: this.workspaces(),
        activeWorkspaceId: this.activeWorkspaceId(),
        activeProjectId: this.activeProjectId(),
        activePageId: this.activePageId(),
        darkMode: this.darkMode(),
        showFinalTrackChanges: this.showFinalTrackChanges(),
        deletedWorkspaceIds: this.deletedWorkspaceIds(),
        deletedProjectIds: this.deletedProjectIds(),
        deletedPageIds: this.deletedPageIds(),
      };
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        void this.persistence.saveState(snapshot);
      }, 220);
    });
  }

  readonly activeWorkspace = computed<EditorWorkspace | null>(
    () =>
      this.workspaces().find((w) => w.id === this.activeWorkspaceId()) ??
      this.workspaces()[0] ??
      null
  );

  readonly activeProject = computed<EditorProject | null>(() => {
    const ws = this.activeWorkspace();
    if (!ws) return null;
    return ws.projects.find((p) => p.id === this.activeProjectId()) ?? ws.projects[0] ?? null;
  });

  readonly activePage = computed<EditorPage | null>(() => {
    const proj = this.activeProject();
    if (!proj) return null;
    return proj.pages.find((pg) => pg.id === this.activePageId()) ?? proj.pages[0] ?? null;
  });

  readonly activeProjectStats = computed(() => {
    const proj = this.activeProject();
    if (!proj) {
      return { totalPages: 0, completePages: 0, inProgressPages: 0, pendingPages: 0 };
    }
    let completePages = 0;
    let inProgressPages = 0;
    let pendingPages = 0;
    for (const pg of proj.pages) {
      if (pg.status === 'complete') completePages++;
      else if (pg.status === 'in_progress') inProgressPages++;
      else pendingPages++;
    }
    return {
      totalPages: proj.pages.length,
      completePages,
      inProgressPages,
      pendingPages,
    };
  });

  readonly activePagePosition = computed(() => {
    const proj = this.activeProject();
    const page = this.activePage();
    if (!proj || !page || proj.pages.length === 0) {
      return { index: 0, total: 0, hasPrev: false, hasNext: false };
    }
    const idx = proj.pages.findIndex((p) => p.id === page.id);
    return {
      index: idx >= 0 ? idx + 1 : 0,
      total: proj.pages.length,
      hasPrev: idx > 0,
      hasNext: idx >= 0 && idx < proj.pages.length - 1,
    };
  });

  readonly diffStats = computed(() => {
    const page = this.activePage();
    if (!page) {
      return { total: 0, pending: 0, accepted: 0, rejected: 0, removedWords: 0, addedWords: 0 };
    }
    let pending = 0;
    let accepted = 0;
    let rejected = 0;
    let removedWords = 0;
    let addedWords = 0;

    for (const h of page.hunks) {
      if (h.status === 'pending') pending++;
      else if (h.status === 'accepted') accepted++;
      else rejected++;

      for (const seg of h.segments) {
        const count = seg.text.trim().split(/\s+/).filter(Boolean).length;
        if (seg.type === 'removed') removedWords += count;
        if (seg.type === 'added') addedWords += count;
      }
    }

    return {
      total: page.hunks.length,
      pending,
      accepted,
      rejected,
      removedWords,
      addedWords,
    };
  });

  readonly hasManualFinalEdits = computed(() => this.activePage()?.manualFinalHtml !== undefined);

  readonly finalOutputHtml = computed(() => {
    const page = this.activePage();
    if (!page) return '';
    if (page.manualFinalHtml !== undefined) {
      return page.manualFinalHtml;
    }
    return this.diffEngine.buildFinalHtml(
      page.sourceHtml,
      page.hunks,
      this.showFinalTrackChanges()
    );
  });

  selectPage(workspaceId: string, projectId: string, pageId: string): void {
    this.activeWorkspaceId.set(workspaceId);
    this.activeProjectId.set(projectId);
    this.activePageId.set(pageId);
  }

  toggleTheme(): void {
    const next = !this.darkMode();
    this.darkMode.set(next);
    document.documentElement.classList.toggle('app-dark', next);
  }

  toggleSidebar(): void {
    this.sidebarCollapsed.update((v) => !v);
  }

  openCommandPalette(): void {
    this.commandPaletteOpen.set(true);
  }

  closeCommandPalette(): void {
    this.commandPaletteOpen.set(false);
  }

  toggleCommandPalette(): void {
    this.commandPaletteOpen.update((v) => !v);
  }

  goToAdjacentPage(delta: -1 | 1): boolean {
    const ws = this.activeWorkspace();
    const proj = this.activeProject();
    const page = this.activePage();
    if (!ws || !proj || !page) return false;
    const idx = proj.pages.findIndex((p) => p.id === page.id);
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= proj.pages.length) return false;
    this.selectPage(ws.id, proj.id, proj.pages[nextIdx].id);
    return true;
  }

  goToNextPendingPage(): boolean {
    const ws = this.activeWorkspace();
    const proj = this.activeProject();
    const page = this.activePage();
    if (!ws || !proj || proj.pages.length === 0) return false;
    const currIdx = page ? proj.pages.findIndex((p) => p.id === page.id) : -1;
    const ordered = [
      ...proj.pages.slice(currIdx + 1),
      ...proj.pages.slice(0, Math.max(0, currIdx + 1)),
    ];
    const target = ordered.find(
      (p) => p.id !== page?.id && (p.status === 'pending' || p.status === 'in_progress')
    );
    if (target) {
      this.selectPage(ws.id, proj.id, target.id);
      return true;
    }
    return false;
  }

  toggleFinalTrackChanges(): void {
    this.clearActivePageFinalEdits();
    this.showFinalTrackChanges.update((v) => !v);
  }

  updateActivePageSource(html: string): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;
    this.updatePageById(targetPageId, (pg) => {
      if (html === pg.sourceHtml) return pg;
      const hunks = this.diffEngine.computeHunks(html, pg.correctedHtml, pg.hunks);
      return {
        ...pg,
        sourceHtml: html,
        manualFinalHtml: undefined,
        status: pg.status === 'pending' ? 'in_progress' : pg.status,
        hunks,
      };
    });
  }

  updateActivePageCorrected(html: string): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;
    this.updatePageById(targetPageId, (pg) => {
      if (html === pg.correctedHtml) return pg;
      const hunks = this.diffEngine.computeHunks(pg.sourceHtml, html, pg.hunks);
      return {
        ...pg,
        correctedHtml: html,
        manualFinalHtml: undefined,
        status: pg.status === 'pending' ? 'in_progress' : pg.status,
        hunks,
      };
    });
  }

  updateActivePageFinal(html: string): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;
    this.updatePageById(targetPageId, (pg) => {
      if (html === pg.manualFinalHtml) return pg;
      return {
        ...pg,
        manualFinalHtml: html,
        status: pg.status === 'pending' ? 'in_progress' : pg.status,
      };
    });
  }

  clearActivePageFinalEdits(): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;
    this.updatePageById(targetPageId, (pg) => ({
      ...pg,
      manualFinalHtml: undefined,
    }));
  }

  setHunkStatus(hunkId: string, status: DiffStatus): boolean {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return false;

    let autoCompleted = false;
    this.updatePageById(targetPageId, (pg) => {
      const nextHunks = pg.hunks.map((h) => (h.id === hunkId ? { ...h, status } : h));
      const allResolved =
        nextHunks.length > 0 && nextHunks.every((h) => h.status !== 'pending');
      let nextStatus: PageStatus = pg.status === 'pending' ? 'in_progress' : pg.status;
      if (this.autoCompleteOnResolve() && allResolved && status !== 'pending' && pg.status !== 'complete') {
        nextStatus = 'complete';
        autoCompleted = true;
      }
      return {
        ...pg,
        manualFinalHtml: undefined,
        status: nextStatus,
        hunks: nextHunks,
      };
    });
    return autoCompleted;
  }

  setAllHunksStatus(status: DiffStatus): boolean {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return false;

    let autoCompleted = false;
    this.updatePageById(targetPageId, (pg) => {
      let nextStatus: PageStatus =
        pg.status === 'pending' && pg.hunks.length > 0 ? 'in_progress' : pg.status;
      if (
        this.autoCompleteOnResolve() &&
        pg.hunks.length > 0 &&
        status !== 'pending' &&
        pg.status !== 'complete'
      ) {
        nextStatus = 'complete';
        autoCompleted = true;
      }
      return {
        ...pg,
        manualFinalHtml: undefined,
        status: nextStatus,
        hunks: pg.hunks.map((h) => ({ ...h, status })),
      };
    });
    return autoCompleted;
  }

  setPageStatus(pageId: string, status: PageStatus): void {
    this.updatePageById(pageId, (pg) => (pg.status === status ? pg : { ...pg, status }));
  }

  setActivePageStatus(status: PageStatus): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;
    this.setPageStatus(targetPageId, status);
  }

  cyclePageStatus(pageId: string): PageStatus | null {
    let nextStatus: PageStatus | null = null;
    this.updatePageById(pageId, (pg) => {
      const order: PageStatus[] = ['pending', 'in_progress', 'complete'];
      const currentIdx = order.indexOf(this.normalizePageStatus(pg.status));
      nextStatus = order[(currentIdx + 1) % order.length];
      return { ...pg, status: nextStatus };
    });
    return nextStatus;
  }

  getPersistedSnapshot(): PersistedAppState {
    return {
      workspaces: this.workspaces(),
      activeWorkspaceId: this.activeWorkspaceId(),
      activeProjectId: this.activeProjectId(),
      activePageId: this.activePageId(),
      darkMode: this.darkMode(),
      showFinalTrackChanges: this.showFinalTrackChanges(),
      deletedWorkspaceIds: this.deletedWorkspaceIds(),
      deletedProjectIds: this.deletedProjectIds(),
      deletedPageIds: this.deletedPageIds(),
    };
  }

  applySyncedState(synced: PersistedAppState): void {
    const normalizedWorkspaces = this.normalizeWorkspaces(synced.workspaces ?? []);
    this.workspaces.set(normalizedWorkspaces);
    if (synced.deletedWorkspaceIds) {
      this.deletedWorkspaceIds.set({ ...synced.deletedWorkspaceIds });
    }
    if (synced.deletedProjectIds) {
      this.deletedProjectIds.set({ ...synced.deletedProjectIds });
    }
    if (synced.deletedPageIds) {
      this.deletedPageIds.set({ ...synced.deletedPageIds });
    }

    const currWsId = this.activeWorkspaceId();
    const hasCurrWs = normalizedWorkspaces.some((w) => w.id === currWsId);
    const nextWs = hasCurrWs
      ? normalizedWorkspaces.find((w) => w.id === currWsId)!
      : normalizedWorkspaces.find((w) => w.id === synced.activeWorkspaceId) ??
        normalizedWorkspaces[0];

    const currProjId = this.activeProjectId();
    const nextProj =
      nextWs?.projects.find((p) => p.id === currProjId) ??
      nextWs?.projects.find((p) => p.id === synced.activeProjectId) ??
      nextWs?.projects[0];

    const currPageId = this.activePageId();
    const nextPage =
      nextProj?.pages.find((pg) => pg.id === currPageId) ??
      nextProj?.pages.find((pg) => pg.id === synced.activePageId) ??
      nextProj?.pages[0];

    this.activeWorkspaceId.set(nextWs?.id ?? '');
    this.activeProjectId.set(nextProj?.id ?? '');
    this.activePageId.set(nextPage?.id ?? '');
  }

  private updatePageById(pageId: string, updater: (pg: EditorPage) => EditorPage): void {
    const now = Date.now();
    let changed = false;
    this.workspaces.update((list) =>
      list.map((ws) => ({
        ...ws,
        projects: ws.projects.map((proj) => ({
          ...proj,
          pages: proj.pages.map((pg) => {
            if (pg.id !== pageId) return pg;
            const updated = updater(pg);
            if (updated === pg) return pg;
            changed = true;
            return { ...updated, updatedAt: now };
          }),
        })),
      }))
    );
    if (changed) {
      this.lastLocalMutationAt.set(now);
    }
  }

  addWorkspace(name: string): void {
    const clean = name.trim();
    if (!clean) return;
    const wsId = `ws-${Date.now()}`;
    const projId = `proj-${Date.now()}`;
    const pageId = `page-${Date.now()}`;
    const blankPage = this.createBlankPage(pageId, 'Untitled Page', 1, 'MD');

    this.workspaces.update((list) => [
      ...list,
      {
        id: wsId,
        name: clean,
        projects: [
          {
            id: projId,
            name: 'Default Project',
            pages: [blankPage],
          },
        ],
      },
    ]);
    this.selectPage(wsId, projId, pageId);
    this.lastLocalMutationAt.set(Date.now());
  }

  addProject(workspaceId: string, name: string): void {
    const clean = name.trim();
    if (!clean) return;
    const projId = `proj-${Date.now()}`;
    const pageId = `page-${Date.now()}`;
    const blankPage = this.createBlankPage(pageId, 'Draft', 1, 'MD');

    this.workspaces.update((list) =>
      list.map((ws) =>
        ws.id !== workspaceId
          ? ws
          : {
              ...ws,
              projects: [...ws.projects, { id: projId, name: clean, pages: [blankPage] }],
            }
      )
    );
    this.selectPage(workspaceId, projId, pageId);
    this.lastLocalMutationAt.set(Date.now());
  }

  addPage(workspaceId: string, projectId: string, title: string): void {
    const clean = title.trim();
    if (!clean) return;
    const pageId = `page-${Date.now()}`;

    this.workspaces.update((list) =>
      list.map((ws) =>
        ws.id !== workspaceId
          ? ws
          : {
              ...ws,
              projects: ws.projects.map((proj) => {
                if (proj.id !== projectId) return proj;
                const nextNum = proj.pages.length + 1;
                const newPage = this.createBlankPage(pageId, clean, nextNum, 'MD');
                return { ...proj, pages: [...proj.pages, newPage] };
              }),
            }
      )
    );
    this.selectPage(workspaceId, projectId, pageId);
    this.lastLocalMutationAt.set(Date.now());
  }

  deleteWorkspace(workspaceId: string): void {
    const now = Date.now();
    this.deletedWorkspaceIds.update((map) => ({ ...map, [workspaceId]: now }));
    this.workspaces.update((list) => list.filter((ws) => ws.id !== workspaceId));
    if (this.activeWorkspaceId() === workspaceId) {
      const firstWs = this.workspaces()[0];
      const firstProj = firstWs?.projects[0];
      const firstPage = firstProj?.pages[0];
      this.activeWorkspaceId.set(firstWs?.id ?? '');
      this.activeProjectId.set(firstProj?.id ?? '');
      this.activePageId.set(firstPage?.id ?? '');
    }
    this.lastLocalMutationAt.set(now);
  }

  renameProject(workspaceId: string, projectId: string, newName: string): void {
    const clean = newName.trim();
    if (!clean) return;
    this.workspaces.update((list) =>
      list.map((ws) =>
        ws.id !== workspaceId
          ? ws
          : {
              ...ws,
              projects: ws.projects.map((p) => (p.id === projectId ? { ...p, name: clean } : p)),
            }
      )
    );
    this.lastLocalMutationAt.set(Date.now());
  }

  renamePage(pageId: string, newTitle: string): void {
    const clean = newTitle.trim();
    if (!clean) return;
    this.updatePageById(pageId, (pg) => ({ ...pg, title: clean }));
  }

  deletePage(workspaceId: string, projectId: string, pageId: string): void {
    const now = Date.now();
    this.deletedPageIds.update((map) => ({ ...map, [pageId]: now }));
    this.workspaces.update((list) =>
      list.map((ws) =>
        ws.id !== workspaceId
          ? ws
          : {
              ...ws,
              projects: ws.projects.map((proj) =>
                proj.id !== projectId
                  ? proj
                  : {
                      ...proj,
                      pages: proj.pages
                        .filter((pg) => pg.id !== pageId)
                        .map((pg, idx) => ({ ...pg, pageNumber: idx + 1 })),
                    }
              ),
            }
      )
    );

    if (this.activePageId() === pageId) {
      const ws = this.workspaces().find((w) => w.id === workspaceId);
      const proj = ws?.projects.find((p) => p.id === projectId);
      this.activePageId.set(proj?.pages[0]?.id ?? '');
    }
    this.lastLocalMutationAt.set(now);
  }

  async importDocument(options: {
    fileName: string;
    base64: string;
    text?: string;
    targetMode: 'new-workspace' | 'existing-workspace';
    workspaceName: string;
    existingWorkspaceId: string;
  }): Promise<number> {
    const isMarkdown = /\.(md|markdown)$/i.test(options.fileName);
    const projId = `proj-imp-${Date.now()}`;
    let newProject: EditorProject;

    if (isMarkdown) {
      const mdText = options.text ?? this.decodeBase64Utf8(options.base64);
      const parsed = this.markdownCodec.importMarkdownFile(options.fileName, mdText);
      newProject = {
        id: projId,
        name: parsed.sourceFileName,
        sourceFileName: parsed.sourceFileName,
        pages: parsed.pages,
      };
    } else {
      const parsed = await this.docxCodec.importDocxFromBase64(options.fileName, options.base64);
      newProject = {
        id: projId,
        name: parsed.sourceFileName,
        sourceFileName: parsed.sourceFileName,
        sourceDocxBase64: parsed.sourceDocxBase64,
        pages: parsed.pages,
      };
    }

    const importedAt = Date.now();
    newProject = {
      ...newProject,
      updatedAt: importedAt,
      pages: newProject.pages.map((pg) => ({ ...pg, updatedAt: pg.updatedAt ?? importedAt })),
    };

    if (options.targetMode === 'new-workspace' || this.workspaces().length === 0) {
      const wsId = `ws-imp-${Date.now()}`;
      const wsName =
        options.workspaceName.trim() ||
        options.fileName.replace(/\.(md|markdown|docx)$/i, '');
      this.workspaces.update((list) => [
        ...list,
        { id: wsId, name: wsName, projects: [newProject] },
      ]);
      this.selectPage(wsId, projId, newProject.pages[0].id);
    } else {
      const targetWsId = options.existingWorkspaceId || this.activeWorkspaceId();
      this.workspaces.update((list) =>
        list.map((ws) =>
          ws.id !== targetWsId ? ws : { ...ws, projects: [...ws.projects, newProject] }
        )
      );
      this.selectPage(targetWsId, projId, newProject.pages[0].id);
    }

    this.lastLocalMutationAt.set(importedAt);
    return newProject.pages.length;
  }

  async exportActiveProjectDocx(): Promise<{ fileName: string; base64: string } | null> {
    const project = this.activeProject();
    if (!project) return null;

    const finalPagesHtml = project.pages.map((pg) => {
      if (pg.manualFinalHtml !== undefined) return pg.manualFinalHtml;
      return this.diffEngine.buildFinalHtml(pg.sourceHtml, pg.hunks, false);
    });

    const base64 = await this.docxCodec.exportProjectToDocxBase64(project, finalPagesHtml);
    const baseName = (project.sourceFileName || project.name).replace(/\.(docx|md|markdown)$/i, '');
    return {
      fileName: `${baseName}_corrected.docx`,
      base64,
    };
  }

  exportActivePageMarkdown(): { fileName: string; content: string } | null {
    const page = this.activePage();
    if (!page) return null;
    const finalHtml =
      page.manualFinalHtml !== undefined
        ? page.manualFinalHtml
        : this.diffEngine.buildFinalHtml(page.sourceHtml, page.hunks, false);
    const cleanHtml = finalHtml.replace(/<del>[\s\S]*?<\/del>/g, '');
    const content = this.markdownCodec.htmlToMarkdown(cleanHtml);
    const safeName = page.title.replace(/[^\w\u0B80-\u0BFF-]+/g, '_').replace(/^_+|_+$/g, '');
    return {
      fileName: `${safeName || 'page_' + page.pageNumber}.md`,
      content,
    };
  }

  exportActiveProjectMarkdown(): { fileName: string; content: string } | null {
    const project = this.activeProject();
    if (!project) return null;
    const sections = project.pages.map((pg) => {
      const finalHtml =
        pg.manualFinalHtml !== undefined
          ? pg.manualFinalHtml
          : this.diffEngine.buildFinalHtml(pg.sourceHtml, pg.hunks, false);
      const cleanHtml = finalHtml.replace(/<del>[\s\S]*?<\/del>/g, '');
      return this.markdownCodec.htmlToMarkdown(cleanHtml);
    });
    const baseName = (project.sourceFileName || project.name).replace(/\.(docx|md|markdown)$/i, '');
    return {
      fileName: `${baseName}_corrected.md`,
      content: sections.join('\n\n---\n\n'),
    };
  }

  exportLocalBackupJson(): { fileName: string; content: string } {
    const now = new Date();
    const stamp = now.toISOString().slice(0, 10);
    const envelope = {
      schemaVersion: 1,
      exportedAt: now.getTime(),
      deviceName: this.persistence.isElectron ? 'Desktop' : 'Web',
      appVersion: this.appVersion,
      state: this.getPersistedSnapshot(),
    };
    return {
      fileName: `diffworkbench-backup-${stamp}.json`,
      content: JSON.stringify(envelope, null, 2),
    };
  }

  importLocalBackupJson(rawJson: string): { ok: boolean; workspaces?: number; pages?: number; error?: string } {
    try {
      const parsed = JSON.parse(rawJson) as {
        state?: PersistedAppState;
        workspaces?: EditorWorkspace[];
      };
      const candidateState: PersistedAppState | null = parsed?.state?.workspaces
        ? parsed.state
        : Array.isArray(parsed?.workspaces)
          ? {
              workspaces: parsed.workspaces,
              activeWorkspaceId: '',
              activeProjectId: '',
              activePageId: '',
              darkMode: this.darkMode(),
              showFinalTrackChanges: this.showFinalTrackChanges(),
            }
          : null;

      if (!candidateState || !Array.isArray(candidateState.workspaces)) {
        return { ok: false, error: 'Invalid backup file format (missing workspaces).' };
      }

      this.applySyncedState({
        ...candidateState,
        darkMode: this.darkMode(),
      });
      this.lastLocalMutationAt.set(Date.now());

      const pages = candidateState.workspaces.reduce(
        (sum, ws) => sum + ws.projects.reduce((pSum, p) => pSum + p.pages.length, 0),
        0
      );
      return {
        ok: true,
        workspaces: candidateState.workspaces.length,
        pages,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to parse backup JSON.',
      };
    }
  }

  private async hydrateFromPersistence(): Promise<void> {
    try {
      const saved = await this.persistence.loadState();
      if (saved && Array.isArray(saved.workspaces)) {
        const normalizedWorkspaces = this.normalizeWorkspaces(saved.workspaces);
        this.workspaces.set(normalizedWorkspaces);
        this.activeWorkspaceId.set(
          saved.activeWorkspaceId || normalizedWorkspaces[0]?.id || ''
        );
        this.activeProjectId.set(
          saved.activeProjectId || normalizedWorkspaces[0]?.projects[0]?.id || ''
        );
        this.activePageId.set(
          saved.activePageId || normalizedWorkspaces[0]?.projects[0]?.pages[0]?.id || ''
        );
        this.darkMode.set(Boolean(saved.darkMode));
        document.documentElement.classList.toggle('app-dark', Boolean(saved.darkMode));
        this.showFinalTrackChanges.set(
          saved.showFinalTrackChanges !== undefined ? Boolean(saved.showFinalTrackChanges) : true
        );
        if (saved.deletedWorkspaceIds) this.deletedWorkspaceIds.set({ ...saved.deletedWorkspaceIds });
        if (saved.deletedProjectIds) this.deletedProjectIds.set({ ...saved.deletedProjectIds });
        if (saved.deletedPageIds) this.deletedPageIds.set({ ...saved.deletedPageIds });
      }
    } finally {
      this.hydrated.set(true);
    }
  }

  private createBlankPage(
    id: string,
    title: string,
    pageNumber: number,
    sourceOrigin: 'MD' | 'DOCX' | 'PDF' | 'Manual'
  ): EditorPage {
    const sourceHtml = `<h1>${title}</h1><p>Original source text for this page.</p>`;
    const correctedHtml = `<h1>${title}</h1><p>Type or paste Markdown here to compare diffs.</p>`;
    return {
      id,
      title,
      pageNumber,
      status: 'pending',
      updatedAt: Date.now(),
      sourceOrigin,
      sourceHtml,
      correctedHtml,
      hunks: this.diffEngine.computeHunks(sourceHtml, correctedHtml),
    };
  }

  private normalizeWorkspaces(workspaces: EditorWorkspace[]): EditorWorkspace[] {
    return workspaces.map((ws) => ({
      ...ws,
      projects: (ws.projects ?? []).map((proj) => ({
        ...proj,
        pages: (proj.pages ?? []).map((pg) => ({
          ...pg,
          status: this.normalizePageStatus(pg.status),
          hunks:
            pg.sourceHtml === pg.correctedHtml
              ? []
              : this.diffEngine.computeHunks(pg.sourceHtml, pg.correctedHtml, pg.hunks ?? []),
        })),
      })),
    }));
  }

  private normalizePageStatus(status: unknown): PageStatus {
    if (status === 'in_progress' || status === 'complete') {
      return status;
    }
    return 'pending';
  }

  setZoom(factor: number): number {
    const numeric = Number(factor);
    const clamped = Number.isFinite(numeric)
      ? Math.min(AppStateService.ZOOM_MAX, Math.max(AppStateService.ZOOM_MIN, numeric))
      : 1;
    const rounded = Math.round(clamped * 100) / 100;
    this.zoomFactor.set(rounded);
    try {
      localStorage.setItem(AppStateService.ZOOM_STORAGE_KEY, String(rounded));
    } catch {
      // Ignore storage quota/access errors
    }
    this.applyZoom(rounded);
    return rounded;
  }

  zoomIn(): number {
    return this.setZoom(this.zoomFactor() + AppStateService.ZOOM_STEP);
  }

  zoomOut(): number {
    return this.setZoom(this.zoomFactor() - AppStateService.ZOOM_STEP);
  }

  resetZoom(): number {
    return this.setZoom(1);
  }

  private loadInitialZoomFactor(): number {
    try {
      const raw = localStorage.getItem(AppStateService.ZOOM_STORAGE_KEY);
      if (!raw) return 1;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) return 1;
      return Math.round(Math.min(AppStateService.ZOOM_MAX, Math.max(AppStateService.ZOOM_MIN, parsed)) * 100) / 100;
    } catch {
      return 1;
    }
  }

  private applyZoom(factor: number): void {
    if (window.electronAPI?.setZoomFactor) {
      document.documentElement.style.removeProperty('--app-zoom');
      document.documentElement.classList.remove('app-css-zoom');
      void window.electronAPI.setZoomFactor(factor);
      return;
    }
    document.documentElement.style.setProperty('--app-zoom', String(factor));
    document.documentElement.classList.toggle('app-css-zoom', factor !== 1);
  }

  private decodeBase64Utf8(base64: string): string {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
}

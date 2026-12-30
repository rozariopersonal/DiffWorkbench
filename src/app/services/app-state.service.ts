import { Injectable, computed, effect, inject, signal } from '@angular/core';
import {
  DiffStatus,
  EditorPage,
  EditorProject,
  EditorWorkspace,
  PersistedAppState,
} from '../models/editor.models';
import { DiffEngineService } from './diff-engine.service';
import { DocxCodecService } from './docx-codec.service';
import { PersistenceService } from './persistence.service';

@Injectable({ providedIn: 'root' })
export class AppStateService {
  private readonly diffEngine = inject(DiffEngineService);
  private readonly docxCodec = inject(DocxCodecService);
  private readonly persistence = inject(PersistenceService);

  readonly workspaces = signal<EditorWorkspace[]>(this.createInitialSeedWorkspaces());
  readonly activeWorkspaceId = signal<string>('ws-editorial');
  readonly activeProjectId = signal<string>('proj-annual-report');
  readonly activePageId = signal<string>('page-exec-summary');
  readonly darkMode = signal<boolean>(false);
  readonly sidebarCollapsed = signal<boolean>(false);
  readonly showFinalTrackChanges = signal<boolean>(true);
  readonly hydrated = signal<boolean>(false);
  readonly storageLabel = computed(() =>
    this.persistence.isElectron ? 'SQLite Local DB' : 'IndexedDB Local Persistence'
  );

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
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
      };
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        void this.persistence.saveState(snapshot);
      }, 220);
    });
  }

  readonly activeWorkspace = computed(
    () =>
      this.workspaces().find((w) => w.id === this.activeWorkspaceId()) ??
      this.workspaces()[0] ??
      null
  );

  readonly activeProject = computed(() => {
    const ws = this.activeWorkspace();
    if (!ws) return null;
    return ws.projects.find((p) => p.id === this.activeProjectId()) ?? ws.projects[0] ?? null;
  });

  readonly activePage = computed(() => {
    const proj = this.activeProject();
    if (!proj) return null;
    return proj.pages.find((pg) => pg.id === this.activePageId()) ?? proj.pages[0] ?? null;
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

  toggleFinalTrackChanges(): void {
    this.clearActivePageFinalEdits();
    this.showFinalTrackChanges.update((v) => !v);
  }

  updateActivePageSource(html: string): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;
    this.workspaces.update((list) =>
      list.map((ws) => ({
        ...ws,
        projects: ws.projects.map((proj) => ({
          ...proj,
          pages: proj.pages.map((pg) => {
            if (pg.id !== targetPageId) return pg;
            const hunks = this.diffEngine.computeHunks(html, pg.correctedHtml, pg.hunks);
            return { ...pg, sourceHtml: html, manualFinalHtml: undefined, hunks };
          }),
        })),
      }))
    );
  }

  updateActivePageCorrected(html: string): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;
    this.workspaces.update((list) =>
      list.map((ws) => ({
        ...ws,
        projects: ws.projects.map((proj) => ({
          ...proj,
          pages: proj.pages.map((pg) => {
            if (pg.id !== targetPageId) return pg;
            const hunks = this.diffEngine.computeHunks(pg.sourceHtml, html, pg.hunks);
            return { ...pg, correctedHtml: html, manualFinalHtml: undefined, hunks };
          }),
        })),
      }))
    );
  }

  updateActivePageFinal(html: string): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;
    this.workspaces.update((list) =>
      list.map((ws) => ({
        ...ws,
        projects: ws.projects.map((proj) => ({
          ...proj,
          pages: proj.pages.map((pg) =>
            pg.id === targetPageId ? { ...pg, manualFinalHtml: html } : pg
          ),
        })),
      }))
    );
  }

  clearActivePageFinalEdits(): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;
    this.workspaces.update((list) =>
      list.map((ws) => ({
        ...ws,
        projects: ws.projects.map((proj) => ({
          ...proj,
          pages: proj.pages.map((pg) =>
            pg.id === targetPageId ? { ...pg, manualFinalHtml: undefined } : pg
          ),
        })),
      }))
    );
  }

  setHunkStatus(hunkId: string, status: DiffStatus): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;

    this.workspaces.update((list) =>
      list.map((ws) => ({
        ...ws,
        projects: ws.projects.map((proj) => ({
          ...proj,
          pages: proj.pages.map((pg) =>
            pg.id !== targetPageId
              ? pg
              : {
                  ...pg,
                  manualFinalHtml: undefined,
                  hunks: pg.hunks.map((h) => (h.id === hunkId ? { ...h, status } : h)),
                }
          ),
        })),
      }))
    );
  }

  setAllHunksStatus(status: DiffStatus): void {
    const targetPageId = this.activePage()?.id;
    if (!targetPageId) return;

    this.workspaces.update((list) =>
      list.map((ws) => ({
        ...ws,
        projects: ws.projects.map((proj) => ({
          ...proj,
          pages: proj.pages.map((pg) =>
            pg.id !== targetPageId
              ? pg
              : {
                  ...pg,
                  manualFinalHtml: undefined,
                  hunks: pg.hunks.map((h) => ({ ...h, status })),
                }
          ),
        })),
      }))
    );
  }

  addWorkspace(name: string): void {
    const clean = name.trim();
    if (!clean) return;
    const wsId = `ws-${Date.now()}`;
    const projId = `proj-${Date.now()}`;
    const pageId = `page-${Date.now()}`;
    const blankPage = this.createBlankPage(pageId, 'Page 1 — Untitled', 1, 'Manual');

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
  }

  addProject(workspaceId: string, name: string): void {
    const clean = name.trim();
    if (!clean) return;
    const projId = `proj-${Date.now()}`;
    const pageId = `page-${Date.now()}`;
    const blankPage = this.createBlankPage(pageId, 'Page 1 — Draft', 1, 'Manual');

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
                const newPage = this.createBlankPage(pageId, clean, nextNum, 'Manual');
                return { ...proj, pages: [...proj.pages, newPage] };
              }),
            }
      )
    );
    this.selectPage(workspaceId, projectId, pageId);
  }

  async importRealDocx(options: {
    fileName: string;
    base64: string;
    targetMode: 'new-workspace' | 'existing-workspace';
    workspaceName: string;
    existingWorkspaceId: string;
  }): Promise<number> {
    const parsed = await this.docxCodec.importDocxFromBase64(options.fileName, options.base64);
    const projId = `proj-docx-${Date.now()}`;

    const newProject: EditorProject = {
      id: projId,
      name: parsed.sourceFileName,
      sourceFileName: parsed.sourceFileName,
      sourceDocxBase64: parsed.sourceDocxBase64,
      pages: parsed.pages,
    };

    if (options.targetMode === 'new-workspace') {
      const wsId = `ws-docx-${Date.now()}`;
      const wsName =
        options.workspaceName.trim() || parsed.sourceFileName.replace(/\.docx$/i, '');
      this.workspaces.update((list) => [
        ...list,
        { id: wsId, name: wsName, projects: [newProject] },
      ]);
      this.selectPage(wsId, projId, parsed.pages[0].id);
    } else {
      const targetWsId = options.existingWorkspaceId || this.activeWorkspaceId();
      this.workspaces.update((list) =>
        list.map((ws) =>
          ws.id !== targetWsId ? ws : { ...ws, projects: [...ws.projects, newProject] }
        )
      );
      this.selectPage(targetWsId, projId, parsed.pages[0].id);
    }

    return parsed.pages.length;
  }

  async exportActiveProjectDocx(): Promise<{ fileName: string; base64: string } | null> {
    const project = this.activeProject();
    if (!project) return null;

    const finalPagesHtml = project.pages.map((pg) => {
      if (pg.manualFinalHtml !== undefined) return pg.manualFinalHtml;
      return this.diffEngine.buildFinalHtml(pg.sourceHtml, pg.hunks, false);
    });

    const base64 = await this.docxCodec.exportProjectToDocxBase64(project, finalPagesHtml);
    const baseName = (project.sourceFileName || project.name).replace(/\.docx$/i, '');
    return {
      fileName: `${baseName}_corrected.docx`,
      base64,
    };
  }

  private async hydrateFromPersistence(): Promise<void> {
    try {
      const saved = await this.persistence.loadState();
      if (saved && Array.isArray(saved.workspaces) && saved.workspaces.length > 0) {
        this.workspaces.set(saved.workspaces);
        this.activeWorkspaceId.set(saved.activeWorkspaceId || saved.workspaces[0].id);
        this.activeProjectId.set(
          saved.activeProjectId || saved.workspaces[0].projects[0]?.id || ''
        );
        this.activePageId.set(
          saved.activePageId || saved.workspaces[0].projects[0]?.pages[0]?.id || ''
        );
        this.darkMode.set(Boolean(saved.darkMode));
        document.documentElement.classList.toggle('app-dark', Boolean(saved.darkMode));
        this.showFinalTrackChanges.set(
          saved.showFinalTrackChanges !== undefined ? Boolean(saved.showFinalTrackChanges) : true
        );
      }
    } finally {
      this.hydrated.set(true);
    }
  }

  private createBlankPage(
    id: string,
    title: string,
    pageNumber: number,
    sourceOrigin: 'DOCX' | 'PDF' | 'Manual'
  ): EditorPage {
    const sourceHtml = `<h2>${title}</h2><p>Original source text for this page.</p>`;
    const correctedHtml = `<h2>${title}</h2><p>Paste or edit externally corrected text for this page.</p>`;
    return {
      id,
      title,
      pageNumber,
      sourceOrigin,
      sourceHtml,
      correctedHtml,
      hunks: this.diffEngine.computeHunks(sourceHtml, correctedHtml),
    };
  }

  private createInitialSeedWorkspaces(): EditorWorkspace[] {
    const execSource = `<h2>Executive Summary</h2><p>During the fourth quarter, our publishing division <strong>achieved record readership</strong> across both print and digital channels. However, several regional teams experienced delays due to <em>legacy production workflows</em> and inconsistent copy review cycles.</p><p>Going forward, the editorial board recommends standardizing document handoffs prior to final layout typesetting. Key priorities include:</p><ul><li>Consolidating regional style guides into a single reference manual.</li><li>Reducing pre-press proofreading turnaround from five days to forty-eight hours.</li><li>Auditing archival PDF exports for typography consistency.</li></ul>`;
    const execCorrected = `<h2>Executive Summary</h2><p>During the fourth quarter, our publishing division <strong>delivered record readership</strong> across print, web, and mobile channels. However, several regional teams experienced minor delays due to <em>outdated production workflows</em> and fragmented copy-review cycles.</p><p>Going forward, the editorial board recommends standardizing manuscript handoffs prior to final layout typesetting. Key priorities include:</p><ul><li>Consolidating regional style guides into a single authoritative reference manual.</li><li>Reducing pre-press proofreading turnaround from five business days to twenty-four hours.</li><li>Auditing archival PDF exports for typography and margin consistency.</li></ul>`;
    const execHunks = this.diffEngine.computeHunks(execSource, execCorrected);
    if (execHunks[0]) execHunks[0].status = 'accepted';
    if (execHunks[3]) execHunks[3].status = 'accepted';
    if (execHunks[4]) execHunks[4].status = 'rejected';

    const finSource = `<h2>Financial Highlights</h2><p>Operating revenue grew by <strong>14.2 percent year-over-year</strong>, driven primarily by enterprise licensing renewals. Subscription churn remained below 3% across all core territories.</p><p>Capital expenditures were concentrated in cloud infrastructure upgrades and automated layout tooling.</p>`;
    const finCorrected = `<h2>Financial Highlights</h2><p>Operating revenue increased by <strong>14.2% year-over-year</strong>, driven primarily by multi-year enterprise licensing renewals. Annual subscription churn remained well below 3% across all core territories.</p><p>Capital expenditures were focused on cloud infrastructure upgrades and automated typesetting tooling.</p>`;
    const finHunks = this.diffEngine.computeHunks(finSource, finCorrected);
    if (finHunks[1]) finHunks[1].status = 'accepted';

    const riskSource = `<h2>Risk &amp; Outlook</h2><p>Macroeconomic uncertainty may impact discretionary print budgets in the first half of next year. Nonetheless, our recurring digital contracts provide strong visibility into baseline earnings.</p>`;
    const riskCorrected = `<h2>Risk &amp; Outlook</h2><p>Macroeconomic volatility may constrain discretionary print budgets during the first half of next year. Nonetheless, our recurring digital subscriptions provide strong visibility into baseline earnings.</p>`;
    const riskHunks = this.diffEngine.computeHunks(riskSource, riskCorrected);

    const launchSource = `<h2>Product Positioning</h2><p>Built for editorial teams that need <u>zero formatting loss</u> when reviewing proofs. Every paragraph retains its exact Word or PDF hierarchy.</p>`;
    const launchCorrected = `<h2>Product Positioning</h2><p>Designed for editorial teams that require <u>zero formatting drift</u> when reviewing final proofs. Every paragraph preserves its exact Word or PDF typography and hierarchy.</p>`;
    const launchHunks = this.diffEngine.computeHunks(launchSource, launchCorrected);

    const legalSource = `<h2>1. Definitions</h2><p><strong>"Deliverables"</strong> means all written documentation, proofread manuscripts, and formatted electronic files prepared by Provider for Client under an applicable Statement of Work.</p><p>Provider shall notify Client promptly in writing if any requested revision impacts delivery timelines.</p>`;
    const legalCorrected = `<h2>1. Definitions</h2><p><strong>"Deliverables"</strong> means all written documentation, proofread manuscripts, and formatted electronic files produced by Provider for Client pursuant to an executed Statement of Work.</p><p>Provider shall notify Client in writing within two (2) business days if any requested revision affects scheduled delivery timelines.</p>`;
    const legalHunks = this.diffEngine.computeHunks(legalSource, legalCorrected);
    if (legalHunks[1]) legalHunks[1].status = 'accepted';

    return [
      {
        id: 'ws-editorial',
        name: 'Editorial Publishing',
        projects: [
          {
            id: 'proj-annual-report',
            name: 'Q4 Annual Report.docx',
            sourceFileName: 'Q4_Annual_Report.docx',
            pages: [
              {
                id: 'page-exec-summary',
                title: 'Page 1 — Executive Summary',
                pageNumber: 1,
                sourceOrigin: 'DOCX',
                sourceHtml: execSource,
                correctedHtml: execCorrected,
                hunks: execHunks,
              },
              {
                id: 'page-financial',
                title: 'Page 2 — Financial Highlights',
                pageNumber: 2,
                sourceOrigin: 'DOCX',
                sourceHtml: finSource,
                correctedHtml: finCorrected,
                hunks: finHunks,
              },
              {
                id: 'page-outlook',
                title: 'Page 3 — Risk & Outlook',
                pageNumber: 3,
                sourceOrigin: 'DOCX',
                sourceHtml: riskSource,
                correctedHtml: riskCorrected,
                hunks: riskHunks,
              },
            ],
          },
          {
            id: 'proj-launch-brief',
            name: 'Product Launch Brief.pdf',
            sourceFileName: 'Product_Launch_Brief.pdf',
            pages: [
              {
                id: 'page-overview',
                title: 'Page 1 — Positioning & Tone',
                pageNumber: 1,
                sourceOrigin: 'PDF',
                sourceHtml: launchSource,
                correctedHtml: launchCorrected,
                hunks: launchHunks,
              },
            ],
          },
        ],
      },
      {
        id: 'ws-legal',
        name: 'Legal & Compliance',
        projects: [
          {
            id: 'proj-msa',
            name: 'Master Services Agreement.docx',
            sourceFileName: 'Master_Services_Agreement.docx',
            pages: [
              {
                id: 'page-definitions',
                title: 'Page 1 — Definitions & Scope',
                pageNumber: 1,
                sourceOrigin: 'DOCX',
                sourceHtml: legalSource,
                correctedHtml: legalCorrected,
                hunks: legalHunks,
              },
            ],
          },
        ],
      },
    ];
  }
}

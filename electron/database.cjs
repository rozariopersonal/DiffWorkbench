const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js/dist/sql-wasm-inline.js');

class DatabaseService {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = null;
  }

  async init() {
    const SQL = await initSqlJs();
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });

    if (fs.existsSync(this.dbPath)) {
      const fileBuffer = fs.readFileSync(this.dbPath);
      this.db = new SQL.Database(fileBuffer);
    } else {
      this.db = new SQL.Database();
    }

    this.ensureSchema();
    this.flushToDisk();
  }

  ensureSchema() {
    this.db.run(`
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        source_file_name TEXT,
        source_docx_base64 TEXT,
        sort_order INTEGER NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS pages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        page_number INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        updated_at INTEGER,
        source_origin TEXT NOT NULL,
        source_html TEXT NOT NULL,
        corrected_html TEXT NOT NULL,
        manual_final_html TEXT,
        docx_para_start INTEGER,
        docx_para_end INTEGER,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS hunks (
        id TEXT NOT NULL,
        page_id TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        block_index INTEGER NOT NULL,
        source_start INTEGER NOT NULL,
        source_end INTEGER NOT NULL,
        section_label TEXT NOT NULL,
        status TEXT NOT NULL,
        original_fragment TEXT NOT NULL,
        accepted_fragment TEXT NOT NULL,
        segments_json TEXT NOT NULL,
        kind TEXT,
        block_tag TEXT,
        PRIMARY KEY (page_id, id),
        FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const pageColumns = this.queryAll('PRAGMA table_info(pages)');
    if (!pageColumns.some((col) => col.name === 'status')) {
      this.db.run("ALTER TABLE pages ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'");
    }
    if (!pageColumns.some((col) => col.name === 'updated_at')) {
      this.db.run('ALTER TABLE pages ADD COLUMN updated_at INTEGER');
    }
  }

  loadState() {
    const wsRows = this.queryAll('SELECT id, name FROM workspaces ORDER BY sort_order ASC');
    if (wsRows.length === 0) {
      return null;
    }

    const projRows = this.queryAll(
      'SELECT id, workspace_id, name, source_file_name, source_docx_base64 FROM projects ORDER BY sort_order ASC'
    );
    const pageRows = this.queryAll(
      'SELECT id, project_id, title, page_number, status, updated_at, source_origin, source_html, corrected_html, manual_final_html, docx_para_start, docx_para_end FROM pages ORDER BY page_number ASC'
    );
    const hunkRows = this.queryAll(
      'SELECT id, page_id, block_index, source_start, source_end, section_label, status, original_fragment, accepted_fragment, segments_json, kind, block_tag FROM hunks ORDER BY sort_order ASC'
    );
    const settingRows = this.queryAll('SELECT key, value FROM app_settings');

    const hunksByPage = new Map();
    for (const row of hunkRows) {
      const list = hunksByPage.get(row.page_id) || [];
      list.push({
        id: row.id,
        blockIndex: row.block_index,
        sourceStart: row.source_start,
        sourceEnd: row.source_end,
        sectionLabel: row.section_label,
        status: row.status,
        originalFragment: row.original_fragment,
        acceptedFragment: row.accepted_fragment,
        segments: JSON.parse(row.segments_json || '[]'),
        kind: row.kind || undefined,
        blockTag: row.block_tag || undefined,
      });
      hunksByPage.set(row.page_id, list);
    }

    const pagesByProject = new Map();
    for (const row of pageRows) {
      const list = pagesByProject.get(row.project_id) || [];
      list.push({
        id: row.id,
        title: row.title,
        pageNumber: row.page_number,
        status: ['pending', 'in_progress', 'complete'].includes(row.status) ? row.status : 'pending',
        updatedAt: row.updated_at !== null && row.updated_at !== undefined ? row.updated_at : undefined,
        sourceOrigin: row.source_origin,
        sourceHtml: row.source_html,
        correctedHtml: row.corrected_html,
        manualFinalHtml: row.manual_final_html !== null ? row.manual_final_html : undefined,
        docxParaStart: row.docx_para_start !== null ? row.docx_para_start : undefined,
        docxParaEnd: row.docx_para_end !== null ? row.docx_para_end : undefined,
        hunks: hunksByPage.get(row.id) || [],
      });
      pagesByProject.set(row.project_id, list);
    }

    const projectsByWs = new Map();
    for (const row of projRows) {
      const list = projectsByWs.get(row.workspace_id) || [];
      list.push({
        id: row.id,
        name: row.name,
        sourceFileName: row.source_file_name || undefined,
        sourceDocxBase64: row.source_docx_base64 || undefined,
        pages: pagesByProject.get(row.id) || [],
      });
      projectsByWs.set(row.workspace_id, list);
    }

    const workspaces = wsRows.map((ws) => ({
      id: ws.id,
      name: ws.name,
      projects: projectsByWs.get(ws.id) || [],
    }));

    const settings = Object.fromEntries(settingRows.map((r) => [r.key, r.value]));

    return {
      workspaces,
      activeWorkspaceId: settings.activeWorkspaceId || workspaces[0]?.id || '',
      activeProjectId: settings.activeProjectId || workspaces[0]?.projects[0]?.id || '',
      activePageId: settings.activePageId || workspaces[0]?.projects[0]?.pages[0]?.id || '',
      darkMode: settings.darkMode === 'true',
      showFinalTrackChanges: settings.showFinalTrackChanges !== 'false',
    };
  }

  saveState(state) {
    this.db.run('BEGIN TRANSACTION');
    try {
      this.db.run('DELETE FROM hunks');
      this.db.run('DELETE FROM pages');
      this.db.run('DELETE FROM projects');
      this.db.run('DELETE FROM workspaces');
      this.db.run('DELETE FROM app_settings');

      const insWs = this.db.prepare(
        'INSERT INTO workspaces (id, name, sort_order) VALUES (?, ?, ?)'
      );
      const insProj = this.db.prepare(
        'INSERT INTO projects (id, workspace_id, name, source_file_name, source_docx_base64, sort_order) VALUES (?, ?, ?, ?, ?, ?)'
      );
      const insPage = this.db.prepare(
        'INSERT INTO pages (id, project_id, title, page_number, status, updated_at, source_origin, source_html, corrected_html, manual_final_html, docx_para_start, docx_para_end) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      const insHunk = this.db.prepare(
        'INSERT INTO hunks (id, page_id, sort_order, block_index, source_start, source_end, section_label, status, original_fragment, accepted_fragment, segments_json, kind, block_tag) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );

      state.workspaces.forEach((ws, wsIdx) => {
        insWs.run([ws.id, ws.name, wsIdx]);
        (ws.projects || []).forEach((proj, projIdx) => {
          insProj.run([
            proj.id,
            ws.id,
            proj.name,
            proj.sourceFileName ?? null,
            proj.sourceDocxBase64 ?? null,
            projIdx,
          ]);
          (proj.pages || []).forEach((pg, pgIdx) => {
            insPage.run([
              pg.id,
              proj.id,
              pg.title,
              pg.pageNumber ?? pgIdx + 1,
              pg.status ?? 'pending',
              pg.updatedAt !== undefined ? pg.updatedAt : null,
              pg.sourceOrigin ?? 'Manual',
              pg.sourceHtml ?? '',
              pg.correctedHtml ?? '',
              pg.manualFinalHtml !== undefined ? pg.manualFinalHtml : null,
              pg.docxParaStart !== undefined ? pg.docxParaStart : null,
              pg.docxParaEnd !== undefined ? pg.docxParaEnd : null,
            ]);
            (pg.hunks || []).forEach((h, hIdx) => {
              insHunk.run([
                h.id,
                pg.id,
                hIdx,
                h.blockIndex ?? 0,
                h.sourceStart ?? 0,
                h.sourceEnd ?? 0,
                h.sectionLabel ?? '',
                h.status ?? 'pending',
                h.originalFragment ?? '',
                h.acceptedFragment ?? '',
                JSON.stringify(h.segments || []),
                h.kind ?? null,
                h.blockTag ?? null,
              ]);
            });
          });
        });
      });

      insWs.free();
      insProj.free();
      insPage.free();
      insHunk.free();

      const insSet = this.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)');
      insSet.run(['activeWorkspaceId', String(state.activeWorkspaceId || '')]);
      insSet.run(['activeProjectId', String(state.activeProjectId || '')]);
      insSet.run(['activePageId', String(state.activePageId || '')]);
      insSet.run(['darkMode', String(Boolean(state.darkMode))]);
      insSet.run(['showFinalTrackChanges', String(Boolean(state.showFinalTrackChanges))]);
      insSet.free();

      this.db.run('COMMIT');
      this.flushToDisk();
      return true;
    } catch (err) {
      this.db.run('ROLLBACK');
      throw err;
    }
  }

  queryAll(sql) {
    const stmt = this.db.prepare(sql);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
  }

  flushToDisk() {
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, this.dbPath);
  }

  close() {
    if (this.db) {
      this.flushToDisk();
      this.db.close();
      this.db = null;
    }
  }
}

module.exports = { DatabaseService };

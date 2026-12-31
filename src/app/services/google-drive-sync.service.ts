import { Injectable, effect, inject, signal } from '@angular/core';
import {
  DriveMergeStats,
  DriveSyncEnvelope,
  DriveSyncMetadata,
  EditorPage,
  EditorProject,
  EditorWorkspace,
  PersistedAppState,
} from '../models/editor.models';
import { AppStateService } from './app-state.service';

interface WebDriveStorage {
  clientId: string;
  autoSync: boolean;
  accessToken?: string;
  expiresAt?: number;
  email?: string;
  lastSyncedAt?: number;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleGsiGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (cfg: {
        client_id: string;
        scope: string;
        callback: (res: GoogleTokenResponse) => void;
        error_callback?: (err: { type?: string; message?: string }) => void;
      }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
    };
  };
}

const WEB_STORAGE_KEY = 'diffworkbench-gdrive-config-v1';
const DRIVE_FOLDER_NAME = 'DiffWorkbench';
const DRIVE_SYNC_FILE_NAME = 'diffworkbench-sync.json';
const DRIVE_SCOPE =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email';

@Injectable({ providedIn: 'root' })
export class GoogleDriveSyncService {
  private readonly appState = inject(AppStateService);

  readonly clientId = signal<string>('');
  readonly hasClientSecret = signal<boolean>(false);
  readonly connected = signal<boolean>(false);
  readonly email = signal<string>('');
  readonly autoSync = signal<boolean>(false);
  readonly syncing = signal<boolean>(false);
  readonly statusText = signal<'Disconnected' | 'Ready' | 'Syncing...' | 'Synced' | 'Error'>(
    'Disconnected'
  );
  readonly lastSyncedAt = signal<number | null>(null);
  readonly lastError = signal<string>('');
  readonly remoteMetadata = signal<DriveSyncMetadata | null>(null);
  readonly remoteSummary = signal<{
    exportedAt?: number;
    deviceName?: string;
    workspaces?: number;
    pages?: number;
  } | null>(null);

  private webAccessToken = '';
  private webTokenExpiresAt = 0;
  private autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressAutoSync = false;
  private initialized = false;
  private gsiLoadPromise: Promise<void> | null = null;

  get isElectron(): boolean {
    return Boolean(window.electronAPI?.isElectron);
  }

  constructor() {
    void this.init();

    effect(() => {
      const mutatedAt = this.appState.lastLocalMutationAt();
      if (!this.initialized || mutatedAt === 0 || this.suppressAutoSync) return;
      if (!this.connected() || !this.autoSync()) return;

      if (this.autoSyncTimer) clearTimeout(this.autoSyncTimer);
      this.autoSyncTimer = setTimeout(() => {
        void this.syncSmart();
      }, 3000);
    });
  }

  async init(): Promise<void> {
    try {
      if (window.electronAPI?.driveLoadConfig) {
        const cfg = await window.electronAPI.driveLoadConfig();
        this.clientId.set(cfg.clientId || '');
        this.hasClientSecret.set(Boolean(cfg.hasClientSecret));
        this.email.set(cfg.email || '');
        this.autoSync.set(Boolean(cfg.autoSync));
        if (cfg.hasRefreshToken && cfg.clientId) {
          this.connected.set(true);
          this.statusText.set('Ready');
          if (this.autoSync()) {
            void this.syncSmart();
          } else {
            void this.refreshRemoteInfo();
          }
        }
      } else {
        const saved = this.readWebStorage();
        this.clientId.set(saved.clientId || '');
        this.autoSync.set(Boolean(saved.autoSync));
        this.email.set(saved.email || '');
        this.lastSyncedAt.set(saved.lastSyncedAt ?? null);
        if (saved.accessToken && saved.expiresAt && saved.expiresAt - Date.now() > 60_000) {
          this.webAccessToken = saved.accessToken;
          this.webTokenExpiresAt = saved.expiresAt;
          this.connected.set(true);
          this.statusText.set('Ready');
          if (this.autoSync()) {
            void this.syncSmart();
          } else {
            void this.refreshRemoteInfo();
          }
        }
      }
    } finally {
      this.initialized = true;
    }
  }

  async saveSettings(clientId: string, clientSecret?: string, autoSync?: boolean): Promise<void> {
    const cleanId = clientId.trim();
    this.clientId.set(cleanId);
    if (autoSync !== undefined) {
      this.autoSync.set(autoSync);
    }

    if (window.electronAPI?.driveSaveSettings) {
      await window.electronAPI.driveSaveSettings({
        clientId: cleanId,
        clientSecret: clientSecret?.trim() || undefined,
        autoSync: this.autoSync(),
      });
      if (clientSecret?.trim()) {
        this.hasClientSecret.set(true);
      }
    } else {
      const saved = this.readWebStorage();
      this.writeWebStorage({
        ...saved,
        clientId: cleanId,
        autoSync: this.autoSync(),
      });
    }
  }

  async signIn(clientId: string, clientSecret?: string): Promise<boolean> {
    const cleanId = clientId.trim();
    if (!cleanId) {
      this.lastError.set('Enter your Google OAuth Client ID first.');
      this.statusText.set('Error');
      return false;
    }

    this.lastError.set('');
    this.syncing.set(true);
    this.statusText.set('Syncing...');

    try {
      await this.saveSettings(cleanId, clientSecret, this.autoSync());

      if (window.electronAPI?.driveSignIn) {
        const res = await window.electronAPI.driveSignIn({
          clientId: cleanId,
          clientSecret: clientSecret?.trim() || undefined,
        });
        if (!res.ok) {
          this.lastError.set(res.error || 'Google sign-in failed.');
          this.statusText.set('Error');
          return false;
        }
        this.connected.set(true);
        this.email.set(res.email || '');
        this.statusText.set('Ready');
        await this.refreshRemoteInfo();
        return true;
      }

      // Web GIS OAuth2 token flow
      const tokenRes = await this.signInWebWithGis(cleanId);
      if (!tokenRes.access_token) {
        this.lastError.set(
          tokenRes.error_description || tokenRes.error || 'Google sign-in was cancelled.'
        );
        this.statusText.set('Error');
        return false;
      }

      this.webAccessToken = tokenRes.access_token;
      this.webTokenExpiresAt = Date.now() + Number(tokenRes.expires_in || 3600) * 1000;
      const userEmail = await this.fetchUserEmail(this.webAccessToken);
      if (userEmail) this.email.set(userEmail);

      const prev = this.readWebStorage();
      this.writeWebStorage({
        ...prev,
        clientId: cleanId,
        autoSync: this.autoSync(),
        accessToken: this.webAccessToken,
        expiresAt: this.webTokenExpiresAt,
        email: this.email(),
      });

      this.connected.set(true);
      this.statusText.set('Ready');
      await this.refreshRemoteInfo();
      return true;
    } catch (err) {
      this.lastError.set(err instanceof Error ? err.message : 'Google sign-in failed.');
      this.statusText.set('Error');
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  async signOut(): Promise<void> {
    if (this.autoSyncTimer) {
      clearTimeout(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
    this.autoSync.set(false);
    this.connected.set(false);
    this.email.set('');
    this.webAccessToken = '';
    this.webTokenExpiresAt = 0;
    this.remoteMetadata.set(null);
    this.remoteSummary.set(null);
    this.lastError.set('');
    this.statusText.set('Disconnected');

    if (window.electronAPI?.driveSignOut) {
      await window.electronAPI.driveSignOut();
    } else {
      this.writeWebStorage({
        clientId: this.clientId(),
        autoSync: false,
      });
    }
  }

  async setAutoSync(enabled: boolean): Promise<void> {
    await this.saveSettings(this.clientId(), undefined, enabled);
    if (enabled && this.connected()) {
      void this.syncSmart();
    }
  }

  async refreshRemoteInfo(): Promise<DriveSyncMetadata | null> {
    const token = await this.getValidAccessToken(false);
    if (!token) return null;

    try {
      const folderId = await this.findAppFolder(token);
      if (!folderId) {
        this.remoteMetadata.set(null);
        this.remoteSummary.set(null);
        return null;
      }

      const meta = await this.findSyncFile(token, folderId);
      this.remoteMetadata.set(meta);
      if (!meta) {
        this.remoteSummary.set(null);
        return null;
      }

      const env = await this.downloadEnvelope(token, meta.fileId);
      const pages = (env.state.workspaces ?? []).reduce(
        (sum, ws) => sum + ws.projects.reduce((pSum, p) => pSum + p.pages.length, 0),
        0
      );
      this.remoteSummary.set({
        exportedAt: env.exportedAt,
        deviceName: env.deviceName,
        workspaces: env.state.workspaces?.length ?? 0,
        pages,
      });
      return meta;
    } catch {
      return null;
    }
  }

  async pushNow(quiet = false): Promise<boolean> {
    if (this.syncing()) return false;
    this.syncing.set(true);
    this.statusText.set('Syncing...');
    if (!quiet) this.lastError.set('');

    try {
      const token = await this.getValidAccessToken(true);
      if (!token) return false;

      const folderId = await this.findOrCreateAppFolder(token);
      const existing = await this.findSyncFile(token, folderId);
      const envelope = this.buildEnvelope(this.appState.getPersistedSnapshot());
      const updatedMeta = await this.uploadEnvelope(token, existing?.fileId ?? null, folderId, envelope);

      this.remoteMetadata.set(updatedMeta);
      this.remoteSummary.set({
        exportedAt: envelope.exportedAt,
        deviceName: envelope.deviceName,
        workspaces: envelope.state.workspaces.length,
        pages: this.countPages(envelope.state),
      });
      const now = Date.now();
      this.lastSyncedAt.set(now);
      this.persistLastSyncedAt(now);
      this.statusText.set('Synced');
      return true;
    } catch (err) {
      this.lastError.set(err instanceof Error ? err.message : 'Failed to push to Google Drive.');
      this.statusText.set('Error');
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  async syncSmart(): Promise<{ ok: boolean; stats?: DriveMergeStats; uploadedOnly?: boolean }> {
    if (this.syncing()) return { ok: false };
    this.syncing.set(true);
    this.statusText.set('Syncing...');
    this.lastError.set('');

    try {
      const token = await this.getValidAccessToken(true);
      if (!token) return { ok: false };

      const folderId = await this.findOrCreateAppFolder(token);
      const existing = await this.findSyncFile(token, folderId);
      const localSnapshot = this.appState.getPersistedSnapshot();

      if (!existing) {
        const envelope = this.buildEnvelope(localSnapshot);
        const meta = await this.uploadEnvelope(token, null, folderId, envelope);
        this.remoteMetadata.set(meta);
        this.remoteSummary.set({
          exportedAt: envelope.exportedAt,
          deviceName: envelope.deviceName,
          workspaces: envelope.state.workspaces.length,
          pages: this.countPages(envelope.state),
        });
        const now = Date.now();
        this.lastSyncedAt.set(now);
        this.persistLastSyncedAt(now);
        this.statusText.set('Synced');
        return { ok: true, uploadedOnly: true };
      }

      const remoteEnv = await this.downloadEnvelope(token, existing.fileId);
      const { merged, stats } = this.mergeStates(localSnapshot, remoteEnv.state);

      this.suppressAutoSync = true;
      try {
        this.appState.applySyncedState(merged);
      } finally {
        this.suppressAutoSync = false;
      }

      const mergedEnvelope = this.buildEnvelope(merged);
      const meta = await this.uploadEnvelope(token, existing.fileId, folderId, mergedEnvelope);
      this.remoteMetadata.set(meta);
      this.remoteSummary.set({
        exportedAt: mergedEnvelope.exportedAt,
        deviceName: mergedEnvelope.deviceName,
        workspaces: merged.workspaces.length,
        pages: this.countPages(merged),
      });

      const now = Date.now();
      this.lastSyncedAt.set(now);
      this.persistLastSyncedAt(now);
      this.statusText.set('Synced');
      return { ok: true, stats };
    } catch (err) {
      this.lastError.set(err instanceof Error ? err.message : 'Google Drive sync failed.');
      this.statusText.set('Error');
      return { ok: false };
    } finally {
      this.syncing.set(false);
    }
  }

  async restoreFromDrive(): Promise<boolean> {
    if (this.syncing()) return false;
    this.syncing.set(true);
    this.statusText.set('Syncing...');
    this.lastError.set('');

    try {
      const token = await this.getValidAccessToken(true);
      if (!token) return false;

      const folderId = await this.findAppFolder(token);
      if (!folderId) {
        this.lastError.set('No DiffWorkbench folder found in Google Drive yet.');
        this.statusText.set('Error');
        return false;
      }
      const existing = await this.findSyncFile(token, folderId);
      if (!existing) {
        this.lastError.set('No saved backup file found in Google Drive yet.');
        this.statusText.set('Error');
        return false;
      }

      const remoteEnv = await this.downloadEnvelope(token, existing.fileId);
      this.suppressAutoSync = true;
      try {
        this.appState.applySyncedState({
          ...remoteEnv.state,
          darkMode: this.appState.darkMode(),
        });
      } finally {
        this.suppressAutoSync = false;
      }

      this.remoteMetadata.set(existing);
      this.remoteSummary.set({
        exportedAt: remoteEnv.exportedAt,
        deviceName: remoteEnv.deviceName,
        workspaces: remoteEnv.state.workspaces.length,
        pages: this.countPages(remoteEnv.state),
      });
      const now = Date.now();
      this.lastSyncedAt.set(now);
      this.persistLastSyncedAt(now);
      this.statusText.set('Synced');
      return true;
    } catch (err) {
      this.lastError.set(err instanceof Error ? err.message : 'Failed to restore from Drive.');
      this.statusText.set('Error');
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  /**
   * Deterministic multi-device merge: combines workspaces/projects/pages from local
   * and remote snapshots, picking the newer `page.updatedAt` whenever the same page
   * was modified on both devices.
   */
  mergeStates(
    local: PersistedAppState,
    remote: PersistedAppState
  ): { merged: PersistedAppState; stats: DriveMergeStats } {
    const stats: DriveMergeStats = {
      addedWorkspaces: 0,
      addedProjects: 0,
      addedPages: 0,
      updatedFromRemote: 0,
      keptLocal: 0,
    };

    const mergedDeletedWs = this.mergeTombstones(
      local.deletedWorkspaceIds,
      remote.deletedWorkspaceIds
    );
    const mergedDeletedProj = this.mergeTombstones(
      local.deletedProjectIds,
      remote.deletedProjectIds
    );
    const mergedDeletedPg = this.mergeTombstones(local.deletedPageIds, remote.deletedPageIds);

    const isDeleted = (map: Record<string, number>, id: string, updatedAt?: number): boolean => {
      const deletedAt = map[id];
      return deletedAt !== undefined && deletedAt >= (updatedAt ?? 0);
    };

    const mergedWorkspaces: EditorWorkspace[] = (local.workspaces ?? [])
      .filter((ws) => !isDeleted(mergedDeletedWs, ws.id, ws.updatedAt))
      .map((ws) => ({
        ...ws,
        projects: (ws.projects ?? [])
          .filter((proj) => !isDeleted(mergedDeletedProj, proj.id, proj.updatedAt))
          .map((proj) => ({
            ...proj,
            pages: (proj.pages ?? [])
              .filter((pg) => !isDeleted(mergedDeletedPg, pg.id, pg.updatedAt))
              .map((pg) => ({ ...pg })),
          })),
      }));

    const wsIndexById = new Map<string, number>();
    mergedWorkspaces.forEach((ws, idx) => wsIndexById.set(ws.id, idx));

    for (const remoteWs of remote.workspaces ?? []) {
      if (isDeleted(mergedDeletedWs, remoteWs.id, remoteWs.updatedAt)) {
        continue;
      }
      const existingWsIdx = wsIndexById.get(remoteWs.id);
      if (existingWsIdx === undefined) {
        const filteredProjects = (remoteWs.projects ?? [])
          .filter((p) => !isDeleted(mergedDeletedProj, p.id, p.updatedAt))
          .map((p) => ({
            ...p,
            pages: (p.pages ?? []).filter((pg) => !isDeleted(mergedDeletedPg, pg.id, pg.updatedAt)),
          }));
        mergedWorkspaces.push({ ...remoteWs, projects: filteredProjects });
        wsIndexById.set(remoteWs.id, mergedWorkspaces.length - 1);
        stats.addedWorkspaces++;
        stats.addedProjects += filteredProjects.length;
        stats.addedPages += filteredProjects.reduce((sum, p) => sum + p.pages.length, 0);
        continue;
      }

      const targetWs = mergedWorkspaces[existingWsIdx];
      const projIndexById = new Map<string, number>();
      targetWs.projects.forEach((p, idx) => projIndexById.set(p.id, idx));

      for (const remoteProj of remoteWs.projects ?? []) {
        if (isDeleted(mergedDeletedProj, remoteProj.id, remoteProj.updatedAt)) {
          continue;
        }
        const existingProjIdx = projIndexById.get(remoteProj.id);
        if (existingProjIdx === undefined) {
          const filteredPages = (remoteProj.pages ?? []).filter(
            (pg) => !isDeleted(mergedDeletedPg, pg.id, pg.updatedAt)
          );
          targetWs.projects.push({ ...remoteProj, pages: filteredPages });
          projIndexById.set(remoteProj.id, targetWs.projects.length - 1);
          stats.addedProjects++;
          stats.addedPages += filteredPages.length;
          continue;
        }

        const targetProj: EditorProject = targetWs.projects[existingProjIdx];
        const pageIndexById = new Map<string, number>();
        targetProj.pages.forEach((pg, idx) => pageIndexById.set(pg.id, idx));

        for (const remotePg of remoteProj.pages ?? []) {
          if (isDeleted(mergedDeletedPg, remotePg.id, remotePg.updatedAt)) {
            continue;
          }
          const existingPgIdx = pageIndexById.get(remotePg.id);
          if (existingPgIdx === undefined) {
            targetProj.pages.push(remotePg);
            pageIndexById.set(remotePg.id, targetProj.pages.length - 1);
            stats.addedPages++;
            continue;
          }

          const localPg: EditorPage = targetProj.pages[existingPgIdx];
          const localTime = localPg.updatedAt ?? 0;
          const remoteTime = remotePg.updatedAt ?? 0;

          if (remoteTime > localTime) {
            targetProj.pages[existingPgIdx] = { ...remotePg };
            stats.updatedFromRemote++;
          } else {
            stats.keptLocal++;
          }
        }
      }
    }

    return {
      merged: {
        workspaces: mergedWorkspaces,
        activeWorkspaceId: local.activeWorkspaceId || remote.activeWorkspaceId || '',
        activeProjectId: local.activeProjectId || remote.activeProjectId || '',
        activePageId: local.activePageId || remote.activePageId || '',
        darkMode: local.darkMode,
        showFinalTrackChanges: local.showFinalTrackChanges,
        deletedWorkspaceIds: mergedDeletedWs,
        deletedProjectIds: mergedDeletedProj,
        deletedPageIds: mergedDeletedPg,
      },
      stats,
    };
  }

  private mergeTombstones(
    localMap?: Record<string, number>,
    remoteMap?: Record<string, number>
  ): Record<string, number> {
    const merged: Record<string, number> = { ...(localMap ?? {}) };
    for (const [id, ts] of Object.entries(remoteMap ?? {})) {
      if (typeof ts === 'number' && ts > (merged[id] ?? 0)) {
        merged[id] = ts;
      }
    }
    return merged;
  }

  private buildEnvelope(state: PersistedAppState): DriveSyncEnvelope {
    const platform = this.isElectron ? 'Desktop' : 'Web';
    return {
      schemaVersion: 1,
      exportedAt: Date.now(),
      deviceName: `${platform} (${navigator.platform || 'Unknown'})`,
      appVersion: this.appState.appVersion,
      state,
    };
  }

  private countPages(state: PersistedAppState): number {
    return (state.workspaces ?? []).reduce(
      (sum, ws) => sum + (ws.projects ?? []).reduce((pSum, p) => pSum + (p.pages?.length ?? 0), 0),
      0
    );
  }

  private async getValidAccessToken(reportError: boolean): Promise<string | null> {
    if (window.electronAPI?.driveGetToken) {
      const res = await window.electronAPI.driveGetToken();
      if (res.ok && res.accessToken) {
        return res.accessToken;
      }
      if (reportError) {
        this.lastError.set(res.error || 'Please sign in to Google Drive first.');
        this.statusText.set('Error');
      }
      return null;
    }

    if (this.webAccessToken && this.webTokenExpiresAt - Date.now() > 30_000) {
      return this.webAccessToken;
    }

    // Attempt silent Web GIS token renewal before disconnecting mid-session
    if (this.clientId() && (this.connected() || this.webAccessToken)) {
      try {
        const refreshed = await this.signInWebWithGis(this.clientId(), '');
        if (refreshed.access_token) {
          this.webAccessToken = refreshed.access_token;
          this.webTokenExpiresAt = Date.now() + Number(refreshed.expires_in || 3600) * 1000;
          const prev = this.readWebStorage();
          this.writeWebStorage({
            ...prev,
            clientId: this.clientId(),
            autoSync: this.autoSync(),
            accessToken: this.webAccessToken,
            expiresAt: this.webTokenExpiresAt,
            email: this.email(),
          });
          this.connected.set(true);
          return this.webAccessToken;
        }
      } catch {
        // Fall through to disconnected message
      }
    }

    if (reportError) {
      this.connected.set(false);
      this.lastError.set('Google session expired. Click Sign in with Google to reconnect.');
      this.statusText.set('Error');
    }
    return null;
  }

  private async findAppFolder(token: string): Promise<string | null> {
    const q = encodeURIComponent(
      `name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
    );
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) {
      throw new Error(`Drive folder lookup failed (${res.status}).`);
    }
    const data = (await res.json()) as { files?: Array<{ id: string }> };
    return data.files?.[0]?.id ?? null;
  }

  private async findOrCreateAppFolder(token: string): Promise<string> {
    const existing = await this.findAppFolder(token);
    if (existing) return existing;

    const res = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: DRIVE_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    if (!res.ok) {
      throw new Error(`Could not create DiffWorkbench Drive folder (${res.status}).`);
    }
    const created = (await res.json()) as { id: string };
    return created.id;
  }

  private async findSyncFile(token: string, folderId: string): Promise<DriveSyncMetadata | null> {
    const q = encodeURIComponent(
      `name='${DRIVE_SYNC_FILE_NAME}' and '${folderId}' in parents and trashed=false`
    );
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime,size)&spaces=drive`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) {
      throw new Error(`Drive sync file lookup failed (${res.status}).`);
    }
    const data = (await res.json()) as {
      files?: Array<{ id: string; name: string; modifiedTime: string; size?: string }>;
    };
    const file = data.files?.[0];
    if (!file) return null;
    return {
      fileId: file.id,
      name: file.name,
      modifiedTime: file.modifiedTime,
      sizeBytes: file.size ? Number(file.size) : undefined,
    };
  }

  private async downloadEnvelope(token: string, fileId: string): Promise<DriveSyncEnvelope> {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      throw new Error(`Could not download Drive backup (${res.status}).`);
    }
    const parsed = (await res.json()) as DriveSyncEnvelope;
    if (!parsed?.state || !Array.isArray(parsed.state.workspaces)) {
      throw new Error('Drive backup file has an invalid format.');
    }
    return parsed;
  }

  private async uploadEnvelope(
    token: string,
    existingFileId: string | null,
    folderId: string,
    envelope: DriveSyncEnvelope
  ): Promise<DriveSyncMetadata> {
    const boundary = `diffworkbench_${Date.now()}`;
    const metadata = existingFileId
      ? { name: DRIVE_SYNC_FILE_NAME }
      : { name: DRIVE_SYNC_FILE_NAME, parents: [folderId] };

    const body = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      JSON.stringify(metadata),
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      JSON.stringify(envelope),
      `--${boundary}--`,
    ].join('\r\n');

    const url = existingFileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=multipart&fields=id,name,modifiedTime,size`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size';

    const res = await fetch(url, {
      method: existingFileId ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    });
    if (!res.ok) {
      throw new Error(`Google Drive upload failed (${res.status}).`);
    }
    const json = (await res.json()) as {
      id: string;
      name: string;
      modifiedTime: string;
      size?: string;
    };
    return {
      fileId: json.id,
      name: json.name,
      modifiedTime: json.modifiedTime,
      sizeBytes: json.size ? Number(json.size) : undefined,
    };
  }

  private async signInWebWithGis(
    clientId: string,
    prompt: string = 'consent'
  ): Promise<GoogleTokenResponse> {
    await this.loadGsiScript();
    const googleObj = (window as unknown as { google?: GoogleGsiGlobal }).google;
    const oauth2 = googleObj?.accounts?.oauth2;
    if (!oauth2) {
      throw new Error('Google Identity Services could not initialize.');
    }

    return new Promise<GoogleTokenResponse>((resolve) => {
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        callback: (response) => resolve(response),
        error_callback: (err) =>
          resolve({ error: err.type || 'popup_error', error_description: err.message }),
      });
      client.requestAccessToken({ prompt });
    });
  }

  private loadGsiScript(): Promise<void> {
    const existing = (window as unknown as { google?: GoogleGsiGlobal }).google?.accounts?.oauth2;
    if (existing) return Promise.resolve();
    if (this.gsiLoadPromise) return this.gsiLoadPromise;

    this.gsiLoadPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Failed to load Google Sign-In script.'));
      document.head.appendChild(script);
    });
    return this.gsiLoadPromise;
  }

  private async fetchUserEmail(token: string): Promise<string> {
    try {
      const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return '';
      const data = (await res.json()) as { email?: string };
      return data.email || '';
    } catch {
      return '';
    }
  }

  private readWebStorage(): WebDriveStorage {
    try {
      const raw = localStorage.getItem(WEB_STORAGE_KEY);
      if (!raw) return { clientId: '', autoSync: false };
      return JSON.parse(raw) as WebDriveStorage;
    } catch {
      return { clientId: '', autoSync: false };
    }
  }

  private writeWebStorage(data: WebDriveStorage): void {
    try {
      localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Ignore storage failures
    }
  }

  private persistLastSyncedAt(ts: number): void {
    if (!window.electronAPI?.isElectron) {
      const prev = this.readWebStorage();
      this.writeWebStorage({ ...prev, lastSyncedAt: ts });
    }
  }
}

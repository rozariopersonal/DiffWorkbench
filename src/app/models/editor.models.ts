export type DiffStatus = 'pending' | 'accepted' | 'rejected';

export type PageStatus = 'pending' | 'in_progress' | 'complete';

export interface PageStatusMeta {
  value: PageStatus;
  label: string;
  icon: string;
}

export const PAGE_STATUS_OPTIONS: PageStatusMeta[] = [
  { value: 'pending', label: 'Pending', icon: 'pi pi-clock' },
  { value: 'in_progress', label: 'In Progress', icon: 'pi pi-pencil' },
  { value: 'complete', label: 'Complete', icon: 'pi pi-check-circle' },
];

export function getPageStatusMeta(status?: PageStatus): PageStatusMeta {
  return PAGE_STATUS_OPTIONS.find((opt) => opt.value === status) ?? PAGE_STATUS_OPTIONS[0];
}

export interface DiffSegment {
  type: 'equal' | 'removed' | 'added';
  text: string;
}

export interface DiffHighlightTarget {
  blockIndex: number;
  start: number;
  end: number;
  phrase: string;
}

export interface DiffHunk {
  id: string;
  blockIndex: number;
  sourceStart: number;
  sourceEnd: number;
  correctedBlockIndex?: number;
  correctedStart?: number;
  correctedEnd?: number;
  sectionLabel: string;
  status: DiffStatus;
  segments: DiffSegment[];
  originalFragment: string;
  acceptedFragment: string;
  kind?: 'inline' | 'added-block' | 'removed-block';
  blockTag?: 'h1' | 'h2' | 'h3' | 'p' | 'li' | 'blockquote' | 'pre';
}

export interface EditorPage {
  id: string;
  title: string;
  pageNumber: number;
  status: PageStatus;
  updatedAt?: number;
  sourceOrigin: 'MD' | 'DOCX' | 'PDF' | 'Manual';
  sourceHtml: string;
  correctedHtml: string;
  manualFinalHtml?: string;
  docxParaStart?: number;
  docxParaEnd?: number;
  hunks: DiffHunk[];
}

export interface EditorProject {
  id: string;
  name: string;
  updatedAt?: number;
  sourceFileName?: string;
  sourceDocxBase64?: string;
  pages: EditorPage[];
}

export interface EditorWorkspace {
  id: string;
  name: string;
  updatedAt?: number;
  projects: EditorProject[];
}

export interface PersistedAppState {
  workspaces: EditorWorkspace[];
  activeWorkspaceId: string;
  activeProjectId: string;
  activePageId: string;
  darkMode: boolean;
  showFinalTrackChanges: boolean;
}

export interface DriveSyncMetadata {
  fileId: string;
  name: string;
  modifiedTime: string;
  sizeBytes?: number;
}

export interface DriveSyncEnvelope {
  schemaVersion: number;
  exportedAt: number;
  deviceName: string;
  appVersion: string;
  state: PersistedAppState;
}

export interface DriveMergeStats {
  addedWorkspaces: number;
  addedProjects: number;
  addedPages: number;
  updatedFromRemote: number;
  keptLocal: number;
}

export interface ElectronDriveConfig {
  clientId: string;
  hasClientSecret: boolean;
  hasRefreshToken: boolean;
  email?: string;
  expiresAt?: number;
  autoSync?: boolean;
}

export interface ElectronDriveAuthResult {
  ok: boolean;
  accessToken?: string;
  expiresAt?: number;
  email?: string;
  error?: string;
}

export interface ElectronBridge {
  isElectron: boolean;
  loadState: () => Promise<PersistedAppState | null>;
  saveState: (state: PersistedAppState) => Promise<boolean>;
  openDocumentFile: () => Promise<{ fileName: string; base64: string; text?: string } | null>;
  saveDocxFile: (defaultName: string, base64: string) => Promise<{ filePath: string } | null>;
  getAppInfo: () => Promise<{ version: string; dbPath: string; platform: string }>;
  driveLoadConfig?: () => Promise<ElectronDriveConfig>;
  driveSaveSettings?: (settings: {
    clientId: string;
    clientSecret?: string;
    autoSync?: boolean;
  }) => Promise<boolean>;
  driveSignIn?: (config: {
    clientId: string;
    clientSecret?: string;
  }) => Promise<ElectronDriveAuthResult>;
  driveGetToken?: () => Promise<ElectronDriveAuthResult>;
  driveSignOut?: () => Promise<boolean>;
}

declare global {
  interface Window {
    electronAPI?: ElectronBridge;
  }
}

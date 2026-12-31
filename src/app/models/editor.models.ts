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

export interface PageLock {
  userId: string;
  userName: string;
  userEmail: string;
  deviceId: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface TeamMember {
  uid: string;
  email: string;
  displayName: string;
  role: 'owner' | 'editor';
  joinedAt: number;
}

export interface CollaboratorPresence {
  uid: string;
  name: string;
  email: string;
  initials: string;
  color: string;
  role: 'owner' | 'editor';
  active: boolean;
  isMe: boolean;
  activePageTitle?: string;
}

export interface PageLockAvatar {
  userId: string;
  name: string;
  initials: string;
  color: string;
  isMe: boolean;
  tooltip: string;
}

const AVATAR_PALETTE = [
  '#4772b3',
  '#2f855a',
  '#c05621',
  '#805ad5',
  '#b83280',
  '#2b6cb0',
  '#975a16',
  '#319795',
];

export function getInitials(nameOrEmail?: string): string {
  const raw = (nameOrEmail || '?').trim();
  const base = raw.includes('@') ? raw.split('@')[0] : raw;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return base.slice(0, 2).toUpperCase() || '?';
}

export function getAvatarColor(seed?: string): string {
  const text = seed || 'default';
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

export interface SharedWorkspaceMeta {
  id: string;
  name: string;
  ownerUid: string;
  ownerEmail: string;
  memberUids: string[];
  memberEmails: string[];
  inviteCode: string;
  members: Record<string, TeamMember>;
  createdAt: number;
  updatedAt: number;
}

export interface EditorPage {
  id: string;
  title: string;
  pageNumber: number;
  status: PageStatus;
  updatedAt?: number;
  updatedBy?: string;
  updatedByEmail?: string;
  revision?: number;
  lock?: PageLock | null;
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
  isShared?: boolean;
  ownerUid?: string;
  ownerEmail?: string;
  inviteCode?: string;
  memberEmails?: string[];
  members?: Record<string, TeamMember>;
  projects: EditorProject[];
}

export interface PersistedAppState {
  workspaces: EditorWorkspace[];
  activeWorkspaceId: string;
  activeProjectId: string;
  activePageId: string;
  darkMode: boolean;
  showFinalTrackChanges: boolean;
  deletedWorkspaceIds?: Record<string, number>;
  deletedProjectIds?: Record<string, number>;
  deletedPageIds?: Record<string, number>;
}

export interface ReleaseAssetInfo {
  name: string;
  url: string;
  size: number;
}

export interface AppUpdateCheckResult {
  ok: boolean;
  currentVersion?: string;
  tagName?: string;
  releaseName?: string;
  htmlUrl?: string;
  publishedAt?: string;
  body?: string;
  assets?: ReleaseAssetInfo[];
  error?: string;
}

export interface AppUpdateState {
  checking: boolean;
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  downloadUrl: string;
  downloadAssetName: string;
  releaseNotes: string;
  publishedAt: string;
  lastCheckedAt: number | null;
  error: string;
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
  checkForUpdate?: () => Promise<AppUpdateCheckResult>;
  openExternalUrl?: (url: string) => Promise<boolean>;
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

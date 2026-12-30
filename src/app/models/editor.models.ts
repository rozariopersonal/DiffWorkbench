export type DiffStatus = 'pending' | 'accepted' | 'rejected';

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
  sourceFileName?: string;
  sourceDocxBase64?: string;
  pages: EditorPage[];
}

export interface EditorWorkspace {
  id: string;
  name: string;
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

export interface ElectronBridge {
  isElectron: boolean;
  loadState: () => Promise<PersistedAppState | null>;
  saveState: (state: PersistedAppState) => Promise<boolean>;
  openDocumentFile: () => Promise<{ fileName: string; base64: string; text?: string } | null>;
  saveDocxFile: (defaultName: string, base64: string) => Promise<{ filePath: string } | null>;
  getAppInfo: () => Promise<{ version: string; dbPath: string; platform: string }>;
}

declare global {
  interface Window {
    electronAPI?: ElectronBridge;
  }
}

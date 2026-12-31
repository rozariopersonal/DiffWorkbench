import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import {
  Auth,
  GoogleAuthProvider,
  User,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile,
} from 'firebase/auth';
import {
  Firestore,
  Unsubscribe,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { firebaseConfig } from '../firebase.config';
import {
  CollaboratorPresence,
  EditorPage,
  EditorProject,
  EditorWorkspace,
  PageLock,
  PageLockAvatar,
  SharedWorkspaceMeta,
  TeamMember,
  getAvatarColor,
  getInitials,
} from '../models/editor.models';
import { AppStateService } from './app-state.service';

export const LOCK_LEASE_MS = 120_000; // 2-minute lease
export const HEARTBEAT_INTERVAL_MS = 60_000; // 60-second heartbeat
const DEVICE_ID_KEY = 'diffworkbench-device-id-v1';

export interface ActiveLockRef {
  workspaceId: string;
  projectId: string;
  pageId: string;
}

@Injectable({ providedIn: 'root' })
export class FirebaseCollabService {
  private readonly appState = inject(AppStateService);

  private app: FirebaseApp | null = null;
  private auth: Auth | null = null;
  private db: Firestore | null = null;

  private workspaceUnsubscribes: Unsubscribe[] = [];
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pushDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private applyingRemote = false;

  readonly dialogOpen = signal<boolean>(false);
  readonly currentUser = signal<User | null>(null);
  readonly deviceId = signal<string>(this.loadOrCreateDeviceId());
  readonly busy = signal<boolean>(false);
  readonly error = signal<string>('');
  readonly statusMessage = signal<string>('');
  readonly sharedWorkspaces = signal<SharedWorkspaceMeta[]>([]);
  readonly activeLockRef = signal<ActiveLockRef | null>(null);
  readonly activePageLock = signal<PageLock | null>(null);
  readonly lockMode = signal<'none' | 'editing' | 'readonly'>('none');

  readonly isSignedIn = computed(() => Boolean(this.currentUser()));
  readonly activeLockSummary = computed(() => {
    const mode = this.lockMode();
    const lock = this.activePageLock();
    if (mode === 'editing') return 'Editing (Locked by you)';
    if (mode === 'readonly' && lock) {
      return `Read-only · Locked by ${lock.userName || lock.userEmail}`;
    }
    return '';
  });

  readonly activeWorkspaceCollaborators = computed<CollaboratorPresence[]>(() => {
    const ws = this.appState.activeWorkspace();
    const user = this.currentUser();
    if (!ws?.isShared || !ws.members) return [];

    const now = Date.now();
    const activePageByUid = new Map<string, string>();
    for (const proj of ws.projects) {
      for (const pg of proj.pages) {
        if (pg.lock && pg.lock.expiresAt > now) {
          activePageByUid.set(pg.lock.userId, pg.title);
        }
      }
    }

    return Object.values(ws.members)
      .map((m) => {
        const isMe = Boolean(user && m.uid === user.uid);
        const activePageTitle = activePageByUid.get(m.uid);
        const active = isMe || Boolean(activePageTitle);
        const name = m.displayName || m.email || 'Editor';
        return {
          uid: m.uid,
          name,
          email: m.email,
          initials: getInitials(name),
          color: getAvatarColor(m.uid || m.email),
          role: m.role,
          active,
          isMe,
          activePageTitle,
        };
      })
      .sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        if (a.isMe !== b.isMe) return a.isMe ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  });

  getPageLockAvatar(page?: EditorPage | null): PageLockAvatar | null {
    const lock = page?.lock;
    if (!lock || lock.expiresAt <= Date.now()) return null;
    const user = this.currentUser();
    const isMe = Boolean(
      user && lock.userId === user.uid && lock.deviceId === this.deviceId()
    );
    const name = lock.userName || lock.userEmail || 'Editor';
    return {
      userId: lock.userId,
      name,
      initials: getInitials(name),
      color: getAvatarColor(lock.userId || lock.userEmail),
      isMe,
      tooltip: isMe
        ? `Locked by you (${name})`
        : `Locked by ${name} (read-only for others)`,
    };
  }

  constructor() {
    this.initFirebase();
    this.setupReactiveHooks();
  }

  private initFirebase(): void {
    try {
      this.app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
      this.auth = getAuth(this.app);
      this.db = getFirestore(this.app);

      onAuthStateChanged(this.auth, (user) => {
        this.currentUser.set(user);
        if (user) {
          void this.refreshSharedWorkspaces();
        } else {
          this.teardownSubscriptions();
          this.sharedWorkspaces.set([]);
          this.clearActiveLockLocal();
        }
      });

      window.addEventListener('beforeunload', () => {
        void this.releaseActiveLock();
      });
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Firebase initialization failed.');
    }
  }

  private setupReactiveHooks(): void {
    // Automatically acquire/release exclusive page lock whenever active page changes
    effect(() => {
      const ws = this.appState.activeWorkspace();
      const proj = this.appState.activeProject();
      const pg = this.appState.activePage();
      const user = this.currentUser();

      if (!user || !ws?.isShared || !proj || !pg) {
        if (this.activeLockRef()) {
          void this.releaseActiveLock();
        }
        this.lockMode.set('none');
        this.activePageLock.set(null);
        return;
      }

      const curr = this.activeLockRef();
      if (curr && curr.workspaceId === ws.id && curr.projectId === proj.id && curr.pageId === pg.id) {
        return;
      }

      void this.switchActiveLock(ws.id, proj.id, pg.id);
    });

    // Push local edits to Firestore when editing a shared page we hold the lock on
    effect(() => {
      const mutatedAt = this.appState.lastLocalMutationAt();
      if (mutatedAt === 0 || this.applyingRemote) return;
      if (this.lockMode() !== 'editing') return;

      const ref = this.activeLockRef();
      const pg = this.appState.activePage();
      if (!ref || !pg || pg.id !== ref.pageId) return;

      if (this.pushDebounceTimer) clearTimeout(this.pushDebounceTimer);
      this.pushDebounceTimer = setTimeout(() => {
        void this.pushPageContent(ref.workspaceId, ref.projectId, pg);
      }, 1500);
    });
  }

  openDialog(): void {
    this.dialogOpen.set(true);
    this.error.set('');
  }

  closeDialog(): void {
    this.dialogOpen.set(false);
  }

  async signInWithGoogle(): Promise<boolean> {
    if (!this.auth) return false;
    this.busy.set(true);
    this.error.set('');
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(this.auth, provider);
      this.statusMessage.set('Signed in with Google.');
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Google sign-in failed.');
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async signInWithEmail(email: string, password: string): Promise<boolean> {
    if (!this.auth) return false;
    this.busy.set(true);
    this.error.set('');
    try {
      await signInWithEmailAndPassword(this.auth, email.trim(), password);
      this.statusMessage.set('Signed in.');
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Email sign-in failed.');
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async signUpWithEmail(email: string, password: string, displayName: string): Promise<boolean> {
    if (!this.auth) return false;
    this.busy.set(true);
    this.error.set('');
    try {
      const cred = await createUserWithEmailAndPassword(this.auth, email.trim(), password);
      if (displayName.trim()) {
        await updateProfile(cred.user, { displayName: displayName.trim() });
      }
      this.statusMessage.set('Account created.');
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not create account.');
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async signOut(): Promise<void> {
    await this.releaseActiveLock();
    this.teardownSubscriptions();
    if (this.auth) {
      await firebaseSignOut(this.auth);
    }
    this.statusMessage.set('Signed out.');
  }

  isPageLockedByOther(page?: EditorPage | null): boolean {
    const lock = page?.lock;
    if (!lock) return false;
    if (lock.expiresAt <= Date.now()) return false;
    const user = this.currentUser();
    if (!user) return true;
    return !(lock.userId === user.uid && lock.deviceId === this.deviceId());
  }

  isPageLockedByMe(page?: EditorPage | null): boolean {
    const lock = page?.lock;
    const user = this.currentUser();
    if (!lock || !user) return false;
    return lock.expiresAt > Date.now() && lock.userId === user.uid && lock.deviceId === this.deviceId();
  }

  async shareLocalWorkspace(ws: EditorWorkspace): Promise<string | null> {
    if (!this.db || !this.currentUser()) {
      this.error.set('Sign in to Firebase first to share a workspace.');
      return null;
    }

    const user = this.currentUser()!;
    this.busy.set(true);
    this.error.set('');
    try {
      const now = Date.now();
      const inviteCode = this.generateInviteCode();
      const ownerEntry: TeamMember = {
        uid: user.uid,
        email: (user.email || '').toLowerCase(),
        displayName: user.displayName || user.email || 'Owner',
        role: 'owner',
        joinedAt: now,
      };

      const wsMeta: SharedWorkspaceMeta = {
        id: ws.id,
        name: ws.name,
        ownerUid: user.uid,
        ownerEmail: ownerEntry.email,
        memberUids: [user.uid],
        memberEmails: ownerEntry.email ? [ownerEntry.email] : [],
        inviteCode,
        members: { [user.uid]: ownerEntry },
        createdAt: now,
        updatedAt: now,
      };

      await setDoc(doc(this.db, 'workspaces', ws.id), wsMeta);
      await setDoc(doc(this.db, 'inviteCodes', inviteCode), {
        workspaceId: ws.id,
        workspaceName: ws.name,
        createdBy: user.uid,
        createdAt: now,
      });

      const batch = writeBatch(this.db);
      for (const proj of ws.projects) {
        const projRef = doc(this.db, 'workspaces', ws.id, 'projects', proj.id);
        batch.set(projRef, {
          id: proj.id,
          name: proj.name,
          sourceFileName: proj.sourceFileName || proj.name,
          createdAt: now,
          updatedAt: proj.updatedAt ?? now,
        });

        for (const pg of proj.pages) {
          const pageRef = doc(this.db, 'workspaces', ws.id, 'projects', proj.id, 'pages', pg.id);
          batch.set(pageRef, this.serializePageForFirestore(pg, 1, null, user, now));
        }
      }
      await batch.commit();

      this.statusMessage.set(`Shared "${ws.name}" (Invite code: ${inviteCode}).`);
      await this.refreshSharedWorkspaces();
      return inviteCode;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Failed to share workspace.');
      return null;
    } finally {
      this.busy.set(false);
    }
  }

  async inviteMemberByEmail(wsId: string, rawEmail: string): Promise<boolean> {
    if (!this.db || !this.currentUser()) return false;
    const email = rawEmail.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      this.error.set('Enter a valid email address.');
      return false;
    }

    this.busy.set(true);
    this.error.set('');
    try {
      await updateDoc(doc(this.db, 'workspaces', wsId), {
        memberEmails: arrayUnion(email),
        updatedAt: Date.now(),
      });
      this.statusMessage.set(`Invited ${email}. They'll see the workspace after signing in.`);
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not send invite.');
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async regenerateInviteCode(wsMeta: SharedWorkspaceMeta): Promise<string | null> {
    if (!this.db || !this.currentUser()) return null;
    const user = this.currentUser()!;
    this.busy.set(true);
    this.error.set('');
    try {
      const nextCode = this.generateInviteCode();
      const now = Date.now();
      await setDoc(doc(this.db, 'inviteCodes', nextCode), {
        workspaceId: wsMeta.id,
        workspaceName: wsMeta.name,
        createdBy: user.uid,
        createdAt: now,
      });
      await updateDoc(doc(this.db, 'workspaces', wsMeta.id), {
        inviteCode: nextCode,
        updatedAt: now,
      });
      if (wsMeta.inviteCode) {
        await deleteDoc(doc(this.db, 'inviteCodes', wsMeta.inviteCode)).catch(() => {});
      }
      this.statusMessage.set(`New invite code generated: ${nextCode}`);
      return nextCode;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not regenerate invite code.');
      return null;
    } finally {
      this.busy.set(false);
    }
  }

  async joinWorkspaceByCode(rawCode: string): Promise<boolean> {
    if (!this.db || !this.currentUser()) {
      this.error.set('Sign in first to join a workspace.');
      return false;
    }
    const code = rawCode.trim().toUpperCase();
    if (code.length < 4) {
      this.error.set('Enter a valid invite code.');
      return false;
    }

    const user = this.currentUser()!;
    this.busy.set(true);
    this.error.set('');
    try {
      const inviteSnap = await getDoc(doc(this.db, 'inviteCodes', code));
      if (!inviteSnap.exists()) {
        this.error.set('Invite code not found.');
        return false;
      }
      const { workspaceId } = inviteSnap.data() as { workspaceId: string };
      const now = Date.now();
      const memberEntry: TeamMember = {
        uid: user.uid,
        email: (user.email || '').toLowerCase(),
        displayName: user.displayName || user.email || 'Editor',
        role: 'editor',
        joinedAt: now,
      };

      // Firestore Security Rules require lastJoinCode === `${inviteCode}:${uid}`
      await updateDoc(doc(this.db, 'workspaces', workspaceId), {
        memberUids: arrayUnion(user.uid),
        [`members.${user.uid}`]: memberEntry,
        lastJoinCode: `${code}:${user.uid}`,
        updatedAt: now,
      });

      this.statusMessage.set('Joined shared workspace!');
      await this.refreshSharedWorkspaces();
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Failed to join workspace.');
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async leaveWorkspace(wsId: string): Promise<boolean> {
    if (!this.db || !this.currentUser()) return false;
    const uid = this.currentUser()!.uid;
    try {
      const wsRef = doc(this.db, 'workspaces', wsId);
      await runTransaction(this.db, async (tx) => {
        const snap = await tx.get(wsRef);
        if (!snap.exists()) return;
        const data = snap.data() as SharedWorkspaceMeta;
        const nextMembers = { ...(data.members || {}) };
        delete nextMembers[uid];
        tx.update(wsRef, {
          memberUids: arrayRemove(uid),
          members: nextMembers,
          updatedAt: Date.now(),
        });
      });
      await this.refreshSharedWorkspaces();
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not leave workspace.');
      return false;
    }
  }

  async refreshSharedWorkspaces(): Promise<void> {
    if (!this.db || !this.currentUser()) return;
    const user = this.currentUser()!;
    this.teardownSubscriptions();

    try {
      const wsCol = collection(this.db, 'workspaces');
      const memberSnap = await getDocs(query(wsCol, where('memberUids', 'array-contains', user.uid)));

      const found = new Map<string, SharedWorkspaceMeta>();
      memberSnap.forEach((d) => found.set(d.id, d.data() as SharedWorkspaceMeta));

      // Auto-join any workspaces where verified email was invited
      if (user.email && user.emailVerified) {
        const emailLower = user.email.toLowerCase();
        const invitedSnap = await getDocs(
          query(wsCol, where('memberEmails', 'array-contains', emailLower))
        );
        for (const d of invitedSnap.docs) {
          if (!found.has(d.id)) {
            const memberEntry: TeamMember = {
              uid: user.uid,
              email: emailLower,
              displayName: user.displayName || emailLower,
              role: 'editor',
              joinedAt: Date.now(),
            };
            await updateDoc(d.ref, {
              memberUids: arrayUnion(user.uid),
              [`members.${user.uid}`]: memberEntry,
              updatedAt: Date.now(),
            }).catch(() => {});
            const refreshed = await getDoc(d.ref);
            if (refreshed.exists()) {
              found.set(refreshed.id, refreshed.data() as SharedWorkspaceMeta);
            }
          }
        }
      }

      const list = Array.from(found.values());
      this.sharedWorkspaces.set(list);

      for (const wsMeta of list) {
        await this.syncAndSubscribeWorkspace(wsMeta);
      }
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not load shared workspaces.');
    }
  }

  async forceUnlockPage(wsId: string, projId: string, pageId: string): Promise<boolean> {
    if (!this.db) return false;
    try {
      await updateDoc(doc(this.db, 'workspaces', wsId, 'projects', projId, 'pages', pageId), {
        lock: null,
        updatedAt: Date.now(),
      });
      this.statusMessage.set('Lock released.');
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Only workspace owners can force-unlock.');
      return false;
    }
  }

  async releaseActiveLock(): Promise<void> {
    const ref = this.activeLockRef();
    this.stopHeartbeat();
    if (!ref || !this.db || !this.currentUser()) {
      this.clearActiveLockLocal();
      return;
    }

    const uid = this.currentUser()!.uid;
    const myDevice = this.deviceId();
    const pageDoc = doc(this.db, 'workspaces', ref.workspaceId, 'projects', ref.projectId, 'pages', ref.pageId);

    this.clearActiveLockLocal();
    try {
      await runTransaction(this.db, async (tx) => {
        const snap = await tx.get(pageDoc);
        if (!snap.exists()) return;
        const data = snap.data() as EditorPage;
        if (data.lock && data.lock.userId === uid && data.lock.deviceId === myDevice) {
          tx.update(pageDoc, { lock: null, updatedAt: Date.now() });
        }
      });
    } catch {
      // Best-effort release; 2-minute lease guarantees cleanup even if offline
    }
  }

  private async switchActiveLock(wsId: string, projId: string, pageId: string): Promise<void> {
    await this.releaseActiveLock();
    await this.acquirePageLock(wsId, projId, pageId);
  }

  private async acquirePageLock(
    wsId: string,
    projId: string,
    pageId: string
  ): Promise<'acquired' | 'locked-by-other' | 'error'> {
    if (!this.db || !this.currentUser()) return 'error';
    const user = this.currentUser()!;
    const myDevice = this.deviceId();
    const pageDoc = doc(this.db, 'workspaces', wsId, 'projects', projId, 'pages', pageId);

    try {
      const outcome = await runTransaction(this.db, async (tx) => {
        const snap = await tx.get(pageDoc);
        if (!snap.exists()) {
          return { status: 'error' as const, lock: null };
        }
        const data = snap.data() as EditorPage;
        const now = Date.now();
        const existingLock = data.lock ?? null;
        const isExpired = !existingLock || existingLock.expiresAt <= now;
        const isMine =
          Boolean(existingLock) &&
          existingLock!.userId === user.uid &&
          existingLock!.deviceId === myDevice;

        if (!isExpired && !isMine) {
          return { status: 'locked-by-other' as const, lock: existingLock };
        }

        const newLock: PageLock = {
          userId: user.uid,
          userName: user.displayName || user.email || 'Editor',
          userEmail: (user.email || '').toLowerCase(),
          deviceId: myDevice,
          acquiredAt: isMine && existingLock ? existingLock.acquiredAt : now,
          expiresAt: now + LOCK_LEASE_MS,
        };
        tx.update(pageDoc, { lock: newLock, updatedAt: now });
        return { status: 'acquired' as const, lock: newLock };
      });

      this.activeLockRef.set({ workspaceId: wsId, projectId: projId, pageId });
      this.activePageLock.set(outcome.lock);
      if (outcome.status === 'acquired') {
        this.lockMode.set('editing');
        this.startHeartbeat();
      } else if (outcome.status === 'locked-by-other') {
        this.lockMode.set('readonly');
        this.stopHeartbeat();
      } else {
        this.lockMode.set('none');
      }
      return outcome.status;
    } catch {
      this.lockMode.set('none');
      return 'error';
    }
  }

  private async renewActiveLock(): Promise<void> {
    const ref = this.activeLockRef();
    if (!ref || !this.db || !this.currentUser() || this.lockMode() !== 'editing') return;

    const user = this.currentUser()!;
    const myDevice = this.deviceId();
    const pageDoc = doc(this.db, 'workspaces', ref.workspaceId, 'projects', ref.projectId, 'pages', ref.pageId);

    try {
      await runTransaction(this.db, async (tx) => {
        const snap = await tx.get(pageDoc);
        if (!snap.exists()) return;
        const data = snap.data() as EditorPage;
        const existingLock = data.lock ?? null;
        if (
          existingLock &&
          existingLock.userId === user.uid &&
          existingLock.deviceId === myDevice
        ) {
          const nextLock: PageLock = {
            ...existingLock,
            expiresAt: Date.now() + LOCK_LEASE_MS,
          };
          tx.update(pageDoc, { lock: nextLock });
          this.activePageLock.set(nextLock);
        } else {
          this.lockMode.set('readonly');
          this.activePageLock.set(existingLock);
          this.stopHeartbeat();
        }
      });
    } catch {
      // Offline during heartbeat: keep editing locally until connection returns
    }
  }

  private async pushPageContent(wsId: string, projId: string, page: EditorPage): Promise<void> {
    if (!this.db || !this.currentUser() || this.lockMode() !== 'editing') return;
    const user = this.currentUser()!;
    const myDevice = this.deviceId();
    const pageDoc = doc(this.db, 'workspaces', wsId, 'projects', projId, 'pages', page.id);

    try {
      await runTransaction(this.db, async (tx) => {
        const snap = await tx.get(pageDoc);
        if (!snap.exists()) return;
        const remote = snap.data() as EditorPage;
        const now = Date.now();
        const lock = remote.lock;
        const canWrite =
          !lock ||
          lock.expiresAt <= now ||
          (lock.userId === user.uid && lock.deviceId === myDevice);
        if (!canWrite) {
          this.lockMode.set('readonly');
          this.activePageLock.set(lock);
          this.stopHeartbeat();
          return;
        }

        const nextRevision = (remote.revision ?? 0) + 1;
        const renewedLock: PageLock = {
          userId: user.uid,
          userName: user.displayName || user.email || 'Editor',
          userEmail: (user.email || '').toLowerCase(),
          deviceId: myDevice,
          acquiredAt: lock?.acquiredAt ?? now,
          expiresAt: now + LOCK_LEASE_MS,
        };
        tx.set(
          pageDoc,
          this.serializePageForFirestore(page, nextRevision, renewedLock, user, now)
        );
      });
    } catch {
      // Keep local state safe in SQLite/IndexedDB
    }
  }

  private async syncAndSubscribeWorkspace(wsMeta: SharedWorkspaceMeta): Promise<void> {
    if (!this.db) return;
    const projectsCol = collection(this.db, 'workspaces', wsMeta.id, 'projects');
    const projectsSnap = await getDocs(projectsCol);

    const localProjects: EditorProject[] = [];
    for (const projDoc of projectsSnap.docs) {
      const pData = projDoc.data() as {
        id: string;
        name: string;
        sourceFileName?: string;
        updatedAt?: number;
      };
      const pagesCol = collection(this.db, 'workspaces', wsMeta.id, 'projects', projDoc.id, 'pages');
      const pagesSnap = await getDocs(pagesCol);
      const pages: EditorPage[] = pagesSnap.docs
        .map((pg) => pg.data() as EditorPage)
        .sort((a, b) => a.pageNumber - b.pageNumber);

      localProjects.push({
        id: pData.id,
        name: pData.name,
        sourceFileName: pData.sourceFileName,
        updatedAt: pData.updatedAt,
        pages,
      });

      const unsub = onSnapshot(pagesCol, (snapshot) => {
        this.handleRemotePagesSnapshot(wsMeta, pData.id, snapshot.docs.map((d) => d.data() as EditorPage));
      });
      this.workspaceUnsubscribes.push(unsub);
    }

    this.upsertSharedWorkspaceInAppState(wsMeta, localProjects);
  }

  private handleRemotePagesSnapshot(
    wsMeta: SharedWorkspaceMeta,
    projectId: string,
    remotePages: EditorPage[]
  ): void {
    const sorted = [...remotePages].sort((a, b) => a.pageNumber - b.pageNumber);
    const activeRef = this.activeLockRef();

    // Update lock state immediately if another user locked/unlocked the active page
    if (activeRef && activeRef.workspaceId === wsMeta.id && activeRef.projectId === projectId) {
      const activeRemote = sorted.find((p) => p.id === activeRef.pageId);
      if (activeRemote) {
        this.activePageLock.set(activeRemote.lock ?? null);
        if (this.isPageLockedByOther(activeRemote)) {
          this.lockMode.set('readonly');
          this.stopHeartbeat();
        } else if (this.isPageLockedByMe(activeRemote)) {
          this.lockMode.set('editing');
        }
      }
    }

    this.applyingRemote = true;
    try {
      const current = this.appState.workspaces();
      const updated = current.map((ws) => {
        if (ws.id !== wsMeta.id) return ws;
        return {
          ...ws,
          isShared: true,
          ownerUid: wsMeta.ownerUid,
          ownerEmail: wsMeta.ownerEmail,
          inviteCode: wsMeta.inviteCode,
          memberEmails: wsMeta.memberEmails,
          members: wsMeta.members,
          projects: ws.projects.map((proj) => {
            if (proj.id !== projectId) return proj;
            return {
              ...proj,
              pages: sorted.map((remotePg) => {
                // While editing a page we hold the lock on, don't overwrite our active keystrokes
                if (this.lockMode() === 'editing' && this.isPageLockedByMe(remotePg)) {
                  const localPg = proj.pages.find((p) => p.id === remotePg.id);
                  if (localPg && (localPg.updatedAt ?? 0) >= (remotePg.updatedAt ?? 0)) {
                    return { ...localPg, lock: remotePg.lock ?? null, revision: remotePg.revision };
                  }
                }
                return remotePg;
              }),
            };
          }),
        };
      });
      this.appState.workspaces.set(updated);
    } finally {
      this.applyingRemote = false;
    }
  }

  private upsertSharedWorkspaceInAppState(wsMeta: SharedWorkspaceMeta, projects: EditorProject[]): void {
    this.applyingRemote = true;
    try {
      const current = this.appState.workspaces();
      const existing = current.find((w) => w.id === wsMeta.id);
      const nextWs: EditorWorkspace = {
        id: wsMeta.id,
        name: wsMeta.name,
        updatedAt: wsMeta.updatedAt,
        isShared: true,
        ownerUid: wsMeta.ownerUid,
        ownerEmail: wsMeta.ownerEmail,
        inviteCode: wsMeta.inviteCode,
        memberEmails: wsMeta.memberEmails,
        members: wsMeta.members,
        projects: projects.map((proj) => {
          const existingProj = existing?.projects.find((p) => p.id === proj.id);
          return {
            ...proj,
            sourceDocxBase64: existingProj?.sourceDocxBase64,
          };
        }),
      };

      const nextList = existing
        ? current.map((w) => (w.id === wsMeta.id ? nextWs : w))
        : [...current, nextWs];
      this.appState.workspaces.set(nextList);

      if (!this.appState.activeWorkspaceId() && nextWs.projects[0]?.pages[0]) {
        this.appState.selectPage(nextWs.id, nextWs.projects[0].id, nextWs.projects[0].pages[0].id);
      }
    } finally {
      this.applyingRemote = false;
    }
  }

  private serializePageForFirestore(
    pg: EditorPage,
    revision: number,
    lock: PageLock | null,
    user: User,
    now: number
  ): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      id: pg.id,
      title: pg.title,
      pageNumber: pg.pageNumber,
      status: pg.status || 'pending',
      revision,
      sourceOrigin: pg.sourceOrigin || 'MD',
      sourceHtml: pg.sourceHtml || '',
      correctedHtml: pg.correctedHtml || '',
      manualFinalHtml: pg.manualFinalHtml ?? null,
      hunks: pg.hunks || [],
      updatedAt: now,
      updatedBy: user.displayName || user.email || user.uid,
      updatedByEmail: (user.email || '').toLowerCase(),
      lock,
    };
    if (pg.docxParaStart !== undefined) payload['docxParaStart'] = pg.docxParaStart;
    if (pg.docxParaEnd !== undefined) payload['docxParaEnd'] = pg.docxParaEnd;
    return payload;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      void this.renewActiveLock();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearActiveLockLocal(): void {
    this.stopHeartbeat();
    this.activeLockRef.set(null);
    this.activePageLock.set(null);
    this.lockMode.set('none');
  }

  private teardownSubscriptions(): void {
    this.stopHeartbeat();
    if (this.pushDebounceTimer) {
      clearTimeout(this.pushDebounceTimer);
      this.pushDebounceTimer = null;
    }
    for (const unsub of this.workspaceUnsubscribes) {
      unsub();
    }
    this.workspaceUnsubscribes = [];
  }

  private generateInviteCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = 'DW-';
    for (let i = 0; i < 6; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  private loadOrCreateDeviceId(): string {
    try {
      const existing = localStorage.getItem(DEVICE_ID_KEY);
      if (existing) return existing;
      const created = `dev-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
      localStorage.setItem(DEVICE_ID_KEY, created);
      return created;
    } catch {
      return `dev-${Date.now().toString(36)}`;
    }
  }
}

import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import {
  FirebaseCollabService,
  HEARTBEAT_INTERVAL_MS,
  LOCK_LEASE_MS,
} from './firebase-collab.service';
import { AppStateService } from './app-state.service';
import { EditorPage, getAvatarColor, getInitials } from '../models/editor.models';

function makePageWithLock(lock: EditorPage['lock']): EditorPage {
  return {
    id: 'pg-lock-1',
    title: 'Chapter 1',
    pageNumber: 1,
    status: 'in_progress',
    sourceOrigin: 'MD',
    sourceHtml: '<p>a</p>',
    correctedHtml: '<p>b</p>',
    hunks: [],
    lock,
  };
}

describe('FirebaseCollabService', () => {
  it('uses a 60s heartbeat and 2-minute lease timeout', () => {
    expect(HEARTBEAT_INTERVAL_MS).toBe(60_000);
    expect(LOCK_LEASE_MS).toBe(120_000);
  });

  it('detects active locks held by another user and ignores expired locks', () => {
    TestBed.configureTestingModule({});
    const service = TestBed.inject(FirebaseCollabService);

    const activeOtherLock = makePageWithLock({
      userId: 'other-user',
      userName: 'Priya',
      userEmail: 'priya@example.com',
      deviceId: 'dev-other',
      acquiredAt: Date.now() - 5_000,
      expiresAt: Date.now() + 60_000,
    });
    expect(service.isPageLockedByOther(activeOtherLock)).toBe(true);
    expect(service.isPageLockedByMe(activeOtherLock)).toBe(false);

    const expiredLock = makePageWithLock({
      userId: 'other-user',
      userName: 'Priya',
      userEmail: 'priya@example.com',
      deviceId: 'dev-other',
      acquiredAt: Date.now() - 180_000,
      expiresAt: Date.now() - 60_000,
    });
    expect(service.isPageLockedByOther(expiredLock)).toBe(false);
    expect(service.isPageLockedByOther(makePageWithLock(null))).toBe(false);
  });

  it('computes avatar initials, color, and active/inactive collaborator states', () => {
    expect(getInitials('Arul Rozario')).toBe('AR');
    expect(getInitials('priya.k@example.com')).toBe('PK');
    expect(getAvatarColor('uid-1')).toBe(getAvatarColor('uid-1'));

    TestBed.configureTestingModule({});
    const appState = TestBed.inject(AppStateService);
    const service = TestBed.inject(FirebaseCollabService);

    appState.workspaces.set([
      {
        id: 'ws-shared',
        name: 'Team Book',
        isShared: true,
        members: {
          'u-active': {
            uid: 'u-active',
            email: 'priya@example.com',
            displayName: 'Priya Kumar',
            role: 'editor',
            joinedAt: 1000,
          },
          'u-idle': {
            uid: 'u-idle',
            email: 'sam@example.com',
            displayName: 'Sam Lee',
            role: 'editor',
            joinedAt: 1000,
          },
        },
        projects: [
          {
            id: 'p-1',
            name: 'Book.md',
            pages: [
              makePageWithLock({
                userId: 'u-active',
                userName: 'Priya Kumar',
                userEmail: 'priya@example.com',
                deviceId: 'dev-priya',
                acquiredAt: Date.now() - 10_000,
                expiresAt: Date.now() + 90_000,
              }),
            ],
          },
        ],
      },
    ]);
    appState.selectPage('ws-shared', 'p-1', 'pg-lock-1');

    const collaborators = service.activeWorkspaceCollaborators();
    expect(collaborators.length).toBe(2);
    expect(collaborators[0].uid).toBe('u-active');
    expect(collaborators[0].active).toBe(true);
    expect(collaborators[0].initials).toBe('PK');
    expect(collaborators[0].activePageTitle).toBe('Chapter 1');

    expect(collaborators[1].uid).toBe('u-idle');
    expect(collaborators[1].active).toBe(false);
    expect(collaborators[1].initials).toBe('SL');

    const lockAvatar = service.getPageLockAvatar(appState.activePage());
    expect(lockAvatar?.initials).toBe('PK');
    expect(lockAvatar?.isMe).toBe(false);
  });
});

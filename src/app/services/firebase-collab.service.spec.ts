import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import {
  FirebaseCollabService,
  HEARTBEAT_INTERVAL_MS,
  LOCK_LEASE_MS,
} from './firebase-collab.service';
import { EditorPage } from '../models/editor.models';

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
});

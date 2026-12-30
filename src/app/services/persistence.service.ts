import { Injectable } from '@angular/core';
import { PersistedAppState } from '../models/editor.models';

@Injectable({ providedIn: 'root' })
export class PersistenceService {
  private readonly dbName = 'diffworkbench-browser-db';
  private readonly legacyDbName = 'proofdiff-browser-db';
  private readonly storeName = 'state';
  private readonly stateKey = 'app-state-v2';

  get isElectron(): boolean {
    return Boolean(window.electronAPI?.isElectron);
  }

  async loadState(): Promise<PersistedAppState | null> {
    if (window.electronAPI?.isElectron) {
      return window.electronAPI.loadState();
    }
    const current = await this.loadFromIndexedDb(this.dbName);
    if (current) {
      return current;
    }
    const legacy = await this.loadFromIndexedDb(this.legacyDbName);
    if (legacy) {
      await this.saveToIndexedDb(legacy);
      return legacy;
    }
    return null;
  }

  async saveState(state: PersistedAppState): Promise<void> {
    if (window.electronAPI?.isElectron) {
      await window.electronAPI.saveState(state);
      return;
    }
    await this.saveToIndexedDb(state);
  }

  private async openBrowserDb(name: string = this.dbName): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  private async loadFromIndexedDb(name: string): Promise<PersistedAppState | null> {
    if (typeof indexedDB === 'undefined') return null;
    try {
      const db = await this.openBrowserDb(name);
      return await new Promise<PersistedAppState | null>((resolve, reject) => {
        const tx = db.transaction(this.storeName, 'readonly');
        const store = tx.objectStore(this.storeName);
        const req = store.get(this.stateKey);
        req.onsuccess = () => resolve((req.result as PersistedAppState) ?? null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  private async saveToIndexedDb(state: PersistedAppState): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const db = await this.openBrowserDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(this.storeName, 'readwrite');
        const store = tx.objectStore(this.storeName);
        store.put(state, this.stateKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore storage quota errors in ephemeral environments
    }
  }
}

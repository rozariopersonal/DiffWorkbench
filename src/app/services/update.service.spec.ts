import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpdateService } from './update.service';
import { ElectronBridge } from '../models/editor.models';

describe('UpdateService', () => {
  let service: UpdateService;
  const originalElectronAPI = window.electronAPI;

  beforeEach(() => {
    localStorage.clear();
    delete window.electronAPI;
    TestBed.configureTestingModule({});
    service = TestBed.inject(UpdateService);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    if (originalElectronAPI) {
      window.electronAPI = originalElectronAPI;
    } else {
      delete window.electronAPI;
    }
  });

  it('compares semver versions accurately', () => {
    expect(service.compareVersions('2.2.0', '2.1.0')).toBe(1);
    expect(service.compareVersions('v2.1.0', '2.1.0')).toBe(0);
    expect(service.compareVersions('2.0.9', '2.1.0')).toBe(-1);
    expect(service.compareVersions('2.10.0', '2.2.0')).toBe(1);
  });

  it('picks matching platform release asset', () => {
    const assets = [
      { name: 'DiffWorkbench-2.2.0-amd64.deb', url: 'https://example/app.deb', size: 10 },
      { name: 'DiffWorkbench-2.2.0-x86_64.AppImage', url: 'https://example/app.AppImage', size: 20 },
      { name: 'DiffWorkbench-Setup-2.2.0-x64.exe', url: 'https://example/app.exe', size: 30 },
    ];
    expect(service.pickPlatformAsset(assets, 'Linux x86_64')?.name).toBe(
      'DiffWorkbench-2.2.0-x86_64.AppImage'
    );
    expect(service.pickPlatformAsset(assets, 'Win32')?.name).toBe(
      'DiffWorkbench-Setup-2.2.0-x64.exe'
    );
  });

  it('detects available updates via Electron IPC bridge', async () => {
    window.electronAPI = {
      isElectron: true,
      checkForUpdate: vi.fn().mockResolvedValue({
        ok: true,
        currentVersion: '2.1.0',
        tagName: 'v2.2.0',
        releaseName: 'DiffWorkbench v2.2.0',
        htmlUrl: 'https://github.com/rozariopersonal/DiffWorkbench/releases/tag/v2.2.0',
        publishedAt: '2026-12-31T05:00:00Z',
        body: 'In-app update check and local backups',
        assets: [
          {
            name: 'DiffWorkbench-2.2.0-x86_64.AppImage',
            url: 'https://github.com/rozariopersonal/DiffWorkbench/releases/download/v2.2.0/DiffWorkbench-2.2.0-x86_64.AppImage',
            size: 150000000,
          },
        ],
      }),
    } as unknown as ElectronBridge;

    const hasUpdate = await service.checkNow(true);
    expect(hasUpdate).toBe(true);
    expect(service.updateAvailable()).toBe(true);
    expect(service.latestVersion()).toBe('2.2.0');
    expect(service.releaseNotes()).toContain('In-app update check');
  });
});

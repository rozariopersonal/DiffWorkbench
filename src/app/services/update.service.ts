import { Injectable, inject, signal } from '@angular/core';
import { AppUpdateCheckResult, ReleaseAssetInfo } from '../models/editor.models';
import { AppStateService } from './app-state.service';

const RELEASES_API_URL =
  'https://api.github.com/repos/rozariopersonal/DiffWorkbench/releases/latest';
const RELEASES_PAGE_URL = 'https://github.com/rozariopersonal/DiffWorkbench/releases';
const CHECK_CACHE_KEY = 'diffworkbench-update-check-v1';
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

@Injectable({ providedIn: 'root' })
export class UpdateService {
  private readonly appState = inject(AppStateService);

  readonly checking = signal<boolean>(false);
  readonly updateAvailable = signal<boolean>(false);
  readonly currentVersion = signal<string>(this.appState.appVersion);
  readonly latestVersion = signal<string>('');
  readonly releaseUrl = signal<string>(RELEASES_PAGE_URL);
  readonly downloadUrl = signal<string>(RELEASES_PAGE_URL);
  readonly downloadAssetName = signal<string>('');
  readonly releaseNotes = signal<string>('');
  readonly publishedAt = signal<string>('');
  readonly lastCheckedAt = signal<number | null>(null);
  readonly error = signal<string>('');
  readonly dialogOpen = signal<boolean>(false);

  constructor() {
    this.restoreCachedStatus();
  }

  openDialog(): void {
    this.dialogOpen.set(true);
    if (!this.lastCheckedAt() || Date.now() - (this.lastCheckedAt() ?? 0) > CHECK_INTERVAL_MS) {
      void this.checkNow(true);
    }
  }

  closeDialog(): void {
    this.dialogOpen.set(false);
  }

  async checkOnStartupIfDue(): Promise<void> {
    const last = this.lastCheckedAt();
    if (last && Date.now() - last < CHECK_INTERVAL_MS) return;
    await this.checkNow(false);
  }

  async checkNow(manual = true): Promise<boolean> {
    if (this.checking()) return false;
    this.checking.set(true);
    if (manual) this.error.set('');

    try {
      const result = await this.fetchLatestRelease();
      if (!result.ok) {
        if (manual) {
          this.error.set(result.error || 'Could not check for updates.');
        }
        return false;
      }

      const current = this.normalizeVersion(result.currentVersion || this.appState.appVersion);
      const latest = this.normalizeVersion(result.tagName || '');
      this.currentVersion.set(current);
      this.latestVersion.set(latest);

      const url = result.htmlUrl || RELEASES_PAGE_URL;
      this.releaseUrl.set(url);
      this.publishedAt.set(result.publishedAt || '');
      this.releaseNotes.set((result.body || '').trim());

      const preferredAsset = this.pickPlatformAsset(result.assets ?? []);
      this.downloadUrl.set(preferredAsset?.url || url);
      this.downloadAssetName.set(preferredAsset?.name || '');

      const hasNewer = Boolean(latest) && this.compareVersions(latest, current) > 0;
      this.updateAvailable.set(hasNewer);

      const checkedAt = Date.now();
      this.lastCheckedAt.set(checkedAt);
      this.error.set('');
      this.persistCache();
      return hasNewer;
    } catch (err) {
      if (manual) {
        this.error.set(err instanceof Error ? err.message : 'Unable to check for updates.');
      }
      return false;
    } finally {
      this.checking.set(false);
    }
  }

  async openDownload(useReleasePage = false): Promise<void> {
    const target = useReleasePage ? this.releaseUrl() : this.downloadUrl() || this.releaseUrl();
    if (window.electronAPI?.openExternalUrl) {
      await window.electronAPI.openExternalUrl(target);
      return;
    }
    window.open(target, '_blank', 'noopener,noreferrer');
  }

  compareVersions(a: string, b: string): number {
    const pa = this.normalizeVersion(a)
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0);
    const pb = this.normalizeVersion(b)
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0);
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
      const va = pa[i] ?? 0;
      const vb = pb[i] ?? 0;
      if (va > vb) return 1;
      if (va < vb) return -1;
    }
    return 0;
  }

  pickPlatformAsset(assets: ReleaseAssetInfo[], platformHint?: string): ReleaseAssetInfo | null {
    if (!assets.length) return null;
    const hint = (platformHint ?? `${navigator.platform} ${navigator.userAgent}`).toLowerCase();
    if (hint.includes('win')) {
      return assets.find((a) => a.name.toLowerCase().endsWith('.exe')) ?? null;
    }
    if (hint.includes('linux')) {
      return (
        assets.find((a) => a.name.toLowerCase().endsWith('.appimage')) ??
        assets.find((a) => a.name.toLowerCase().endsWith('.deb')) ??
        null
      );
    }
    return assets.find((a) => !a.name.endsWith('.blockmap')) ?? null;
  }

  private normalizeVersion(version: string): string {
    return (version || '').trim().replace(/^v/i, '');
  }

  private async fetchLatestRelease(): Promise<AppUpdateCheckResult> {
    if (window.electronAPI?.checkForUpdate) {
      return window.electronAPI.checkForUpdate();
    }

    const res = await fetch(RELEASES_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) {
      return { ok: false, error: `GitHub returned ${res.status}` };
    }
    const data = (await res.json()) as {
      tag_name?: string;
      name?: string;
      html_url?: string;
      published_at?: string;
      body?: string;
      assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
    };
    return {
      ok: true,
      currentVersion: this.appState.appVersion,
      tagName: data.tag_name || '',
      releaseName: data.name || data.tag_name || '',
      htmlUrl: data.html_url || RELEASES_PAGE_URL,
      publishedAt: data.published_at || '',
      body: data.body || '',
      assets: (data.assets ?? []).map((a) => ({
        name: a.name || '',
        url: a.browser_download_url || '',
        size: a.size || 0,
      })),
    };
  }

  private persistCache(): void {
    try {
      localStorage.setItem(
        CHECK_CACHE_KEY,
        JSON.stringify({
          updateAvailable: this.updateAvailable(),
          latestVersion: this.latestVersion(),
          releaseUrl: this.releaseUrl(),
          downloadUrl: this.downloadUrl(),
          downloadAssetName: this.downloadAssetName(),
          publishedAt: this.publishedAt(),
          releaseNotes: this.releaseNotes(),
          lastCheckedAt: this.lastCheckedAt(),
        })
      );
    } catch {
      // Ignore storage errors
    }
  }

  private restoreCachedStatus(): void {
    try {
      const raw = localStorage.getItem(CHECK_CACHE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<{
        updateAvailable: boolean;
        latestVersion: string;
        releaseUrl: string;
        downloadUrl: string;
        downloadAssetName: string;
        publishedAt: string;
        releaseNotes: string;
        lastCheckedAt: number;
      }>;
      if (parsed.latestVersion) {
        this.latestVersion.set(parsed.latestVersion);
        this.updateAvailable.set(
          this.compareVersions(parsed.latestVersion, this.appState.appVersion) > 0
        );
      }
      if (parsed.releaseUrl) this.releaseUrl.set(parsed.releaseUrl);
      if (parsed.downloadUrl) this.downloadUrl.set(parsed.downloadUrl);
      if (parsed.downloadAssetName) this.downloadAssetName.set(parsed.downloadAssetName);
      if (parsed.publishedAt) this.publishedAt.set(parsed.publishedAt);
      if (parsed.releaseNotes) this.releaseNotes.set(parsed.releaseNotes);
      if (parsed.lastCheckedAt) this.lastCheckedAt.set(parsed.lastCheckedAt);
    } catch {
      // Ignore malformed cache
    }
  }
}

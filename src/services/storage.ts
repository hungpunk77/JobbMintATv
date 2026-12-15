import type {
  ContentSource,
  LastDroppedCast,
  MediaDetail,
  MediaItem,
  MediaType,
  WatchProgressEntry,
} from '../types';

const FAVORITES_KEY = 'jmtv_favorites_v1';
const PROGRESS_KEY = 'jmtv_progress_v1';
const QUALITY_KEY = 'jmtv_preferred_quality_v1';
const FONT_SCALE_KEY = 'jmtv_font_scale_v1';
const API_BASE_KEY = 'jmtv_api_base';
const LAST_CAST_KEY = 'jmtv_last_cast_v1';
const CONTENT_SOURCE_KEY = 'jmtv_content_source_v1';
const AUTO_PLAY_NEXT_KEY = 'jmtv_auto_play_next_v1';

export function loadContentSource(): ContentSource {
  try {
    const val = localStorage.getItem(CONTENT_SOURCE_KEY);
    if (val === 'sorozatok') return 'sorozatok';
  } catch {
    // ignore
  }
  return 'jobbmintatv';
}

export function applyThemeForSource(source: ContentSource): void {
  if (typeof document === 'undefined') return;
  if (source === 'sorozatok') {
    document.documentElement.dataset.source = 'sorozatok';
  } else {
    delete document.documentElement.dataset.source;
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', source === 'sorozatok' ? '#070B12' : '#0A0B0E');
  }
}

export function saveContentSource(source: ContentSource): void {
  applyThemeForSource(source);
  try {
    localStorage.setItem(CONTENT_SOURCE_KEY, source);
  } catch {
    // ignore
  }
}

export type FontScaleOption = 'normal' | 'large' | 'xlarge' | 'xxlarge';

export const FONT_SCALE_OPTIONS: {
  id: FontScaleOption;
  label: string;
  percentLabel: string;
  rootPx: string;
}[] = [
  { id: 'normal', label: 'Normál', percentLabel: '100%', rootPx: '16px' },
  { id: 'large', label: 'Nagy', percentLabel: '112%', rootPx: '18px' },
  { id: 'xlarge', label: 'Nagyobb', percentLabel: '125%', rootPx: '20px' },
  { id: 'xxlarge', label: 'Extra nagy', percentLabel: '140%', rootPx: '22.4px' },
];

export function loadFontScale(): FontScaleOption {
  try {
    const val = localStorage.getItem(FONT_SCALE_KEY) as FontScaleOption | null;
    if (val && FONT_SCALE_OPTIONS.some((o) => o.id === val)) {
      return val;
    }
  } catch {
    // ignore
  }
  return 'normal';
}

export function applyFontScale(scale: FontScaleOption): void {
  if (typeof document === 'undefined') return;
  const opt = FONT_SCALE_OPTIONS.find((o) => o.id === scale) || FONT_SCALE_OPTIONS[0];
  document.documentElement.style.fontSize = opt.rootPx;
}

export function saveFontScale(scale: FontScaleOption): void {
  applyFontScale(scale);
  try {
    localStorage.setItem(FONT_SCALE_KEY, scale);
  } catch {
    // ignore
  }
}

export function loadCustomApiBase(): string {
  try {
    return localStorage.getItem(API_BASE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveCustomApiBase(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) {
      localStorage.setItem(API_BASE_KEY, clean);
    } else {
      localStorage.removeItem(API_BASE_KEY);
    }
  } catch {
    // ignore
  }
}

export function loadFavorites(): MediaItem[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveFavorites(items: MediaItem[]): void {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(items));
  } catch {
    // ignore quota errors
  }
}

export function loadProgressMap(): Record<string, WatchProgressEntry> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveProgressMap(map: Record<string, WatchProgressEntry>): void {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function loadPreferredQuality(): string {
  try {
    return localStorage.getItem(QUALITY_KEY) || '720p';
  } catch {
    return '720p';
  }
}

export function savePreferredQuality(quality: string): void {
  try {
    localStorage.setItem(QUALITY_KEY, quality);
  } catch {
    // ignore
  }
}

export function loadAutoPlayNext(): boolean {
  try {
    return localStorage.getItem(AUTO_PLAY_NEXT_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveAutoPlayNext(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_PLAY_NEXT_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

export function epKey(season: number, episode: number): string {
  return `${season}:${episode}`;
}

export function getSavedPositionForItem(
  entry?: WatchProgressEntry,
  season?: number,
  episode?: number
): number {
  if (!entry) return 0;
  if (entry.type === 'series' && season && episode) {
    const key = epKey(season, episode);
    const perEp = entry.episodePositions?.[key];
    if (typeof perEp === 'number' && Number.isFinite(perEp)) {
      return Math.max(0, Math.floor(perEp));
    }
    if (entry.season === season && entry.episode === episode) {
      return Math.max(0, Math.floor(entry.positionSeconds || 0));
    }
    return 0;
  }
  return Math.max(0, Math.floor(entry.positionSeconds || 0));
}

export function upsertWatchProgress(params: {
  slug: string;
  source?: ContentSource;
  title: string;
  posterUrl?: string;
  type: MediaType;
  season?: number;
  episode?: number;
  positionSeconds: number;
  durationSeconds?: number;
  totalSeasons?: number;
  markWatched?: boolean;
}): Record<string, WatchProgressEntry> {
  const map = loadProgressMap();
  const existing = map[params.slug];
  const watchedSet = new Set(existing?.watchedEpisodes || []);
  const nextEpisodePositions = { ...(existing?.episodePositions || {}) };
  const safePos = Math.max(0, Math.floor(params.positionSeconds));

  if (params.season && params.episode) {
    const key = epKey(params.season, params.episode);
    if (params.markWatched) {
      watchedSet.add(key);
      nextEpisodePositions[key] = 0;
    } else if (safePos > 0) {
      nextEpisodePositions[key] = safePos;
    }
  }

  const nextEntry: WatchProgressEntry = {
    slug: params.slug,
    source: params.source || existing?.source || 'jobbmintatv',
    title: params.title || existing?.title || params.slug,
    posterUrl: params.posterUrl || existing?.posterUrl || '',
    type: params.type || existing?.type || 'movie',
    season: params.season ?? existing?.season,
    episode: params.episode ?? existing?.episode,
    positionSeconds: params.markWatched ? 0 : safePos,
    durationSeconds:
      (params.durationSeconds && params.durationSeconds > 0
        ? Math.floor(params.durationSeconds)
        : existing?.durationSeconds) || 0,
    updatedAt: Date.now(),
    watchedEpisodes: Array.from(watchedSet),
    episodePositions: nextEpisodePositions,
    totalSeasons: params.totalSeasons || existing?.totalSeasons,
  };

  const nextMap = { ...map, [params.slug]: nextEntry };
  saveProgressMap(nextMap);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('jmtv-progress-updated'));
  }
  return nextMap;
}

export function loadLastCastSnapshot(): LastDroppedCast | null {
  try {
    const raw = localStorage.getItem(LAST_CAST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LastDroppedCast;
    if (!parsed || typeof parsed.positionSeconds !== 'number') return null;
    // Expire snapshots older than 24 hours
    if (Date.now() - (parsed.droppedAt || 0) > 24 * 60 * 60 * 1000) {
      localStorage.removeItem(LAST_CAST_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveLastCastSnapshot(snapshot: LastDroppedCast | null): void {
  try {
    if (!snapshot) {
      localStorage.removeItem(LAST_CAST_KEY);
    } else {
      localStorage.setItem(LAST_CAST_KEY, JSON.stringify(snapshot));
    }
  } catch {
    // ignore
  }
}

/**
 * Determines which episode to resume or play next for a series:
 * - If current episode is unfinished (<85%), resume it.
 * - If current episode is marked watched, advance to the next episode in the season (or next season's ep 1).
 * - Otherwise start at Season 1 Episode 1.
 */
export function getRecommendedEpisode(
  detail: MediaDetail,
  entry?: WatchProgressEntry
): { season: number; episode: number; isResume: boolean } {
  const firstSeason = detail.seasons[0] || 1;
  if (!entry) {
    const firstEp = detail.episodesBySeason[firstSeason]?.[0]?.episode || 1;
    return { season: firstSeason, episode: firstEp, isResume: false };
  }

  const watchedSet = new Set(entry.watchedEpisodes || []);
  const curSeason = entry.season || firstSeason;
  const curEpisode = entry.episode || 1;
  const curKey = epKey(curSeason, curEpisode);
  const curSavedPos = getSavedPositionForItem(entry, curSeason, curEpisode);

  if (!watchedSet.has(curKey) && curSavedPos > 5) {
    return { season: curSeason, episode: curEpisode, isResume: true };
  }

  // Find next unwatched episode after curSeason/curEpisode
  const seasonEps = detail.episodesBySeason[curSeason] || [];
  const nextInSeason = seasonEps.find(
    (e) => e.episode > curEpisode && !watchedSet.has(epKey(curSeason, e.episode))
  );
  if (nextInSeason) {
    return { season: curSeason, episode: nextInSeason.episode, isResume: false };
  }

  // Try next season if current episode was the last in current season
  if (watchedSet.has(curKey)) {
    const nextSeasonIdx = detail.seasons.indexOf(curSeason) + 1;
    if (nextSeasonIdx > 0 && nextSeasonIdx < detail.seasons.length) {
      const nextSeason = detail.seasons[nextSeasonIdx];
      const nextSeasonEps = detail.episodesBySeason[nextSeason];
      const epNum = nextSeasonEps?.[0]?.episode || 1;
      return { season: nextSeason, episode: epNum, isResume: false };
    }
  }

  return { season: curSeason, episode: curEpisode, isResume: curSavedPos > 5 };
}

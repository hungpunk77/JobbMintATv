import type {
  ContentSource,
  EpisodeItem,
  GenreOption,
  MediaDetail,
  MediaItem,
  ResolvedVideo,
  SortOption,
} from '../types';
import {
  nativeFetchCatalog,
  nativeFetchGenres,
  nativeFetchHomeFeed,
  nativeFetchMediaDetail,
  nativeFetchSeasonEpisodes,
  nativeResolveVideoStream,
  nativeSearchMedia,
} from './nativeScraper';

function getCustomApiBase(): string {
  try {
    const custom = localStorage.getItem('jmtv_api_base');
    if (custom && custom.trim()) {
      return custom.trim().replace(/\/+$/, '');
    }
  } catch {
    // ignore
  }
  return '';
}

function isNativeWithDirectHttp(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.Capacitor?.isNativePlatform?.() &&
      window.Capacitor?.Plugins?.JobbMintaCast?.httpFetch
  );
}

function shouldUseNativeDirect(): boolean {
  if (!isNativeWithDirectHttp()) return false;
  const custom = getCustomApiBase();
  if (custom) return false;

  const envBase = (import.meta.env.VITE_API_BASE as string | undefined)?.trim() || '';
  if (!envBase) return true;
  // Ignore temporary AI Studio URLs when running inside standalone native APK
  if (envBase.includes('ais-pre-') || envBase.includes('ais-dev-')) return true;
  return false;
}

export function getApiBase(): string {
  const custom = getCustomApiBase();
  if (custom) return custom;

  const envBase = import.meta.env.VITE_API_BASE as string | undefined;
  if (envBase && envBase.trim()) {
    return envBase.trim().replace(/\/+$/, '');
  }
  return '';
}

export function resolveAssetUrl(url?: string): string {
  if (!url) return '';
  if (url.startsWith('/api/')) {
    if (shouldUseNativeDirect()) {
      try {
        const parsed = new URL(url, 'https://localhost');
        const directTarget = parsed.searchParams.get('url');
        if (directTarget) return directTarget;
      } catch {
        // ignore
      }
    }
    const base = getApiBase();
    return base ? `${base}${url}` : url;
  }
  return url;
}

function normalizeMediaItem(item: MediaItem, defaultSource?: ContentSource): MediaItem {
  return {
    ...item,
    source: item.source || defaultSource,
    posterUrl: resolveAssetUrl(item.posterUrl),
  };
}

async function apiGet<T>(path: string): Promise<T> {
  const base = getApiBase();
  let res: Response;
  try {
    res = await fetch(`${base}${path}`);
  } catch (err) {
    const msg = (err as Error)?.message || '';
    if (msg.toLowerCase().includes('failed to fetch') || msg.toLowerCase().includes('network')) {
      throw new Error(
        'Nem sikerült elérni a szervert. Ellenőrizd az internetkapcsolatot vagy a Beállításokban a háttérszerver címét.'
      );
    }
    throw err;
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error((errBody as { error?: string }).error || `Hiba (${res.status})`);
  }
  return (await res.json()) as T;
}

export async function fetchHomeFeed(source: ContentSource = 'jobbmintatv'): Promise<{
  fresh: MediaItem[];
  popularMovies: MediaItem[];
  popularSeries: MediaItem[];
}> {
  if (shouldUseNativeDirect()) {
    return nativeFetchHomeFeed(source);
  }
  const qs = new URLSearchParams({ source });
  const data = await apiGet<{
    fresh: MediaItem[];
    popularMovies: MediaItem[];
    popularSeries: MediaItem[];
  }>(`/api/home?${qs.toString()}`);
  return {
    fresh: data.fresh.map((it) => normalizeMediaItem(it, source)),
    popularMovies: data.popularMovies.map((it) => normalizeMediaItem(it, source)),
    popularSeries: data.popularSeries.map((it) => normalizeMediaItem(it, source)),
  };
}

export async function fetchGenres(source: ContentSource = 'jobbmintatv'): Promise<GenreOption[]> {
  if (shouldUseNativeDirect()) {
    return nativeFetchGenres(source);
  }
  const qs = new URLSearchParams({ source });
  const data = await apiGet<{ genres: GenreOption[] }>(`/api/genres?${qs.toString()}`);
  return data.genres;
}

export async function fetchCatalog(params: {
  type: 'movie' | 'series' | 'all';
  genre?: string;
  sort?: SortOption;
  page?: number;
  source?: ContentSource;
}): Promise<{ items: MediaItem[]; page: number; hasMore: boolean }> {
  const source = params.source || 'jobbmintatv';
  if (shouldUseNativeDirect()) {
    return nativeFetchCatalog({ ...params, source });
  }
  const qs = new URLSearchParams();
  qs.set('source', source);
  qs.set('type', params.type);
  if (params.genre) qs.set('genre', params.genre);
  if (params.sort) qs.set('sort', params.sort);
  if (params.page) qs.set('page', String(params.page));
  const data = await apiGet<{ items: MediaItem[]; page: number; hasMore: boolean }>(
    `/api/catalog?${qs.toString()}`
  );
  return {
    ...data,
    items: data.items.map((it) => normalizeMediaItem(it, source)),
  };
}

export async function searchMedia(
  query: string,
  type: 'all' | 'movie' | 'series' = 'all',
  source: ContentSource = 'jobbmintatv'
): Promise<MediaItem[]> {
  if (shouldUseNativeDirect()) {
    return nativeSearchMedia(query, type, source);
  }
  const qs = new URLSearchParams({ q: query, type, source });
  const data = await apiGet<{ items: MediaItem[] }>(`/api/search?${qs.toString()}`);
  return data.items.map((it) => normalizeMediaItem(it, source));
}

export async function fetchMediaDetail(
  slug: string,
  source: ContentSource = 'jobbmintatv'
): Promise<MediaDetail> {
  if (shouldUseNativeDirect()) {
    return nativeFetchMediaDetail(slug, source);
  }
  const qs = new URLSearchParams({ source });
  const data = await apiGet<MediaDetail>(`/api/detail/${encodeURIComponent(slug)}?${qs.toString()}`);
  return {
    ...data,
    source: data.source || source,
    posterUrl: resolveAssetUrl(data.posterUrl),
    related: data.related.map((it) => normalizeMediaItem(it, source)),
  };
}

export async function fetchSeasonEpisodes(
  slug: string,
  season: number,
  source: ContentSource = 'jobbmintatv'
): Promise<EpisodeItem[]> {
  if (shouldUseNativeDirect()) {
    return nativeFetchSeasonEpisodes(slug, season, source);
  }
  const qs = new URLSearchParams({ source });
  const data = await apiGet<{ episodes: EpisodeItem[] }>(
    `/api/season/${encodeURIComponent(slug)}/${season}?${qs.toString()}`
  );
  return data.episodes;
}

export async function resolveVideoStream(params: {
  slug: string;
  season?: number;
  episode?: number;
  episodeUrl?: string;
  embedUrl?: string;
  source?: ContentSource;
}): Promise<ResolvedVideo> {
  const source = params.source || 'jobbmintatv';
  if (shouldUseNativeDirect()) {
    return nativeResolveVideoStream({ ...params, source });
  }
  const qs = new URLSearchParams();
  qs.set('source', source);
  qs.set('slug', params.slug);
  if (params.season) qs.set('season', String(params.season));
  if (params.episode) qs.set('episode', String(params.episode));
  if (params.episodeUrl) qs.set('episodeUrl', params.episodeUrl);
  if (params.embedUrl) qs.set('embedUrl', params.embedUrl);
  const data = await apiGet<ResolvedVideo>(`/api/resolve?${qs.toString()}`);
  return {
    ...data,
    sources: data.sources.map((s) => ({
      ...s,
      proxyUrl: resolveAssetUrl(s.proxyUrl),
    })),
  };
}

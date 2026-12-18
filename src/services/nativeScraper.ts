import {
  GENRES,
  getCatalogCore,
  getHomeFeedCore,
  getMediaDetailCore,
  getSeasonEpisodesCore,
  resolveMediaVideoCore,
  searchCatalogCore,
} from '../lib/jobbmintatvScraperCore';
import {
  SOROZATOK_GENRES,
  getSorozatokCatalogCore,
  getSorozatokDetailCore,
  getSorozatokHomeFeedCore,
  getSorozatokSeasonEpisodesCore,
  resolveSorozatokMediaVideoCore,
  searchSorozatokCatalogCore,
} from '../lib/sorozatokScraperCore';
import type { ExtractorContext, HttpFetcher } from '../lib/videaExtractorCore';
import type {
  ContentSource,
  EpisodeItem,
  GenreOption,
  MediaDetail,
  MediaItem,
  ResolvedVideo,
  SortOption,
} from '../types';

function decodeBase64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

const nativeHttpFetch: HttpFetcher = async (url, opts) => {
  const plugin = window.Capacitor?.Plugins?.JobbMintaCast;
  if (!plugin?.httpFetch) {
    throw new Error('Natív hálózati modul nem elérhető.');
  }
  const res = await plugin.httpFetch({
    url,
    method: opts?.method,
    headers: opts?.headers,
    body: opts?.body,
    timeoutMs: opts?.timeoutMs ?? 12000,
    forceIpv4: opts?.forceIpv4,
    manualRedirect: opts?.manualRedirect,
  });
  return {
    ok: res.ok,
    status: res.status,
    contentType: res.contentType || '',
    bytes: decodeBase64ToBytes(res.bodyBase64 || ''),
    setCookies: Array.isArray(res.setCookies) ? res.setCookies : [],
    videaXs: res.videaXs || undefined,
    finalUrl: res.finalUrl || undefined,
    location: res.location || undefined,
  };
};

const NATIVE_CTX: ExtractorContext = {
  fetchHttp: nativeHttpFetch,
  useProxyUrls: false,
};

export async function nativeFetchHomeFeed(source: ContentSource = 'jobbmintatv'): Promise<{
  fresh: MediaItem[];
  popularMovies: MediaItem[];
  popularSeries: MediaItem[];
}> {
  if (source === 'sorozatok') {
    return getSorozatokHomeFeedCore(NATIVE_CTX);
  }
  return getHomeFeedCore(NATIVE_CTX);
}

export function nativeFetchGenres(source: ContentSource = 'jobbmintatv'): GenreOption[] {
  return source === 'sorozatok' ? SOROZATOK_GENRES : GENRES;
}

export async function nativeFetchCatalog(params: {
  type: 'movie' | 'series' | 'all';
  genre?: string;
  sort?: SortOption;
  page?: number;
  source?: ContentSource;
}): Promise<{ items: MediaItem[]; page: number; hasMore: boolean }> {
  if (params.source === 'sorozatok') {
    return getSorozatokCatalogCore(NATIVE_CTX, params);
  }
  return getCatalogCore(NATIVE_CTX, params);
}

export async function nativeSearchMedia(
  query: string,
  type: 'all' | 'movie' | 'series' = 'all',
  source: ContentSource = 'jobbmintatv'
): Promise<MediaItem[]> {
  if (source === 'sorozatok') {
    return searchSorozatokCatalogCore(NATIVE_CTX, query);
  }
  return searchCatalogCore(NATIVE_CTX, query, type);
}

export async function nativeFetchMediaDetail(
  slug: string,
  source: ContentSource = 'jobbmintatv'
): Promise<MediaDetail> {
  if (source === 'sorozatok') {
    return getSorozatokDetailCore(NATIVE_CTX, slug);
  }
  return getMediaDetailCore(NATIVE_CTX, slug);
}

export async function nativeFetchSeasonEpisodes(
  slug: string,
  season: number,
  source: ContentSource = 'jobbmintatv'
): Promise<EpisodeItem[]> {
  if (source === 'sorozatok') {
    return getSorozatokSeasonEpisodesCore(NATIVE_CTX, slug, season);
  }
  return getSeasonEpisodesCore(NATIVE_CTX, slug, season);
}

export async function nativeResolveVideoStream(params: {
  slug: string;
  season?: number;
  episode?: number;
  episodeUrl?: string;
  embedUrl?: string;
  source?: ContentSource;
}): Promise<ResolvedVideo> {
  const res =
    params.source === 'sorozatok'
      ? await resolveSorozatokMediaVideoCore(NATIVE_CTX, params)
      : await resolveMediaVideoCore(NATIVE_CTX, params);
  if (
    res.sources.length === 0 &&
    res.embedUrl &&
    !res.embedUrl.includes('youtube') &&
    typeof window !== 'undefined' &&
    window.Capacitor?.Plugins?.JobbMintaCast?.extractEmbedStream
  ) {
    try {
      const embedReferer =
        params.source === 'sorozatok'
          ? 'https://sorozatok.net/'
          : 'https://jobbmintatv.pro/';
      const extracted = await window.Capacitor.Plugins.JobbMintaCast.extractEmbedStream({
        embedUrl: res.embedUrl,
        referer: embedReferer,
      });
      if (extracted?.url) {
        return {
          ...res,
          sources: [
            {
              quality: extracted.mimeType?.includes('mpegurl') ? 'Auto (HLS)' : 'Auto',
              height: 720,
              mimeType: extracted.mimeType || 'video/mp4',
              url: extracted.url,
              proxyUrl: extracted.url,
              isHd: true,
            },
          ],
        };
      }
    } catch {
      // Keep embedUrl fallback if native hidden-WebView extraction fails
    }
  }
  return res;
}

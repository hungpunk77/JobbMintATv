import {
  GENRES,
  getCatalogCore,
  getHomeFeedCore,
  getMediaDetailCore,
  getSeasonEpisodesCore,
  resolveMediaVideoCore,
  searchCatalogCore,
} from '../src/lib/jobbmintatvScraperCore';
import type { ExtractorContext } from '../src/lib/videaExtractorCore';
import type { EpisodeItem, MediaDetail, MediaItem, SortOption } from '../src/types';
import { nodeHttpFetch, type ExtractedVideo } from './videaExtractor';

export { GENRES };

const NODE_CTX: ExtractorContext = {
  fetchHttp: nodeHttpFetch,
  useProxyUrls: true,
};

export async function getHomeFeed(): Promise<{
  fresh: MediaItem[];
  popularMovies: MediaItem[];
  popularSeries: MediaItem[];
}> {
  return getHomeFeedCore(NODE_CTX);
}

export async function getCatalog(params: {
  type: 'movie' | 'series' | 'all';
  genre?: string;
  sort?: SortOption;
  page?: number;
}): Promise<{ items: MediaItem[]; page: number; hasMore: boolean }> {
  return getCatalogCore(NODE_CTX, params);
}

export async function searchCatalog(
  query: string,
  typeFilter: 'all' | 'movie' | 'series' = 'all'
): Promise<MediaItem[]> {
  return searchCatalogCore(NODE_CTX, query, typeFilter);
}

export async function getSeasonEpisodes(slug: string, season: number): Promise<EpisodeItem[]> {
  return getSeasonEpisodesCore(NODE_CTX, slug, season);
}

export async function getMediaDetail(slug: string): Promise<MediaDetail> {
  return getMediaDetailCore(NODE_CTX, slug);
}

export async function resolveMediaVideo(params: {
  slug?: string;
  season?: number;
  episode?: number;
  embedUrl?: string;
}): Promise<
  ExtractedVideo & {
    mirrors: { label: string; url: string; provider: string }[];
    trailerYoutubeId?: string;
  }
> {
  return resolveMediaVideoCore(NODE_CTX, params);
}

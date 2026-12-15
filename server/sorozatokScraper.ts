import {
  SOROZATOK_GENRES,
  getSorozatokCatalogCore,
  getSorozatokDetailCore,
  getSorozatokHomeFeedCore,
  getSorozatokSeasonEpisodesCore,
  resolveSorozatokMediaVideoCore,
  searchSorozatokCatalogCore,
} from '../src/lib/sorozatokScraperCore';
import type { ExtractorContext } from '../src/lib/videaExtractorCore';
import type {
  EpisodeItem,
  MediaDetail,
  MediaItem,
  ResolvedVideo,
  SortOption,
} from '../src/types';
import { nodeHttpFetch } from './videaExtractor';

const NODE_CTX: ExtractorContext = {
  fetchHttp: nodeHttpFetch,
  useProxyUrls: true,
};

export { SOROZATOK_GENRES };

export async function getSorozatokHomeFeed(): Promise<{
  fresh: MediaItem[];
  popularMovies: MediaItem[];
  popularSeries: MediaItem[];
}> {
  return getSorozatokHomeFeedCore(NODE_CTX);
}

export async function getSorozatokCatalog(params: {
  type?: 'movie' | 'series' | 'all';
  genre?: string;
  sort?: SortOption;
  page?: number;
}): Promise<{ items: MediaItem[]; page: number; hasMore: boolean }> {
  return getSorozatokCatalogCore(NODE_CTX, params);
}

export async function searchSorozatokCatalog(query: string): Promise<MediaItem[]> {
  return searchSorozatokCatalogCore(NODE_CTX, query);
}

export async function getSorozatokDetail(slug: string): Promise<MediaDetail> {
  return getSorozatokDetailCore(NODE_CTX, slug);
}

export async function getSorozatokSeasonEpisodes(
  slug: string,
  season: number
): Promise<EpisodeItem[]> {
  return getSorozatokSeasonEpisodesCore(NODE_CTX, slug, season);
}

export async function resolveSorozatokMediaVideo(params: {
  slug?: string;
  season?: number;
  episode?: number;
  episodeUrl?: string;
  embedUrl?: string;
}): Promise<ResolvedVideo> {
  return resolveSorozatokMediaVideoCore(NODE_CTX, params);
}

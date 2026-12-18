export type MediaType = 'movie' | 'series';

export type ContentSource = 'jobbmintatv' | 'sorozatok';

export type SortOption = 'friss' | 'nepszeru' | 'imdb' | 'ev' | 'latogato' | 'cim';

export interface GenreOption {
  slug: string;
  label: string;
}

export interface MediaItem {
  slug: string;
  source?: ContentSource;
  title: string;
  originalTitle?: string;
  type: MediaType;
  posterUrl: string;
  year?: string;
  imdb?: string;
  subtitled?: boolean;
  addedLabel?: string;
  viewsLabel?: string;
  url: string;
}

export interface EpisodeItem {
  season: number;
  episode: number;
  title: string;
  url: string;
}

export interface MediaDetail extends MediaItem {
  description: string;
  genres: GenreOption[];
  director?: string;
  cast: string[];
  ageRating?: string;
  currentViewers?: string;
  totalViews?: string;
  updatedLabel?: string;
  imdbUrl?: string;
  seasons: number[];
  episodesBySeason: Record<number, EpisodeItem[]>;
  related: MediaItem[];
}

export interface VideoSource {
  quality: string; // e.g. '1080p', '720p', '480p', '360p', '240p'
  height: number;
  width?: number;
  mimeType: string;
  url: string;
  proxyUrl: string;
  isHd: boolean;
}

export interface ResolvedVideo {
  provider: 'videa' | 'indavideo' | 'okru' | 'iframe' | 'unknown';
  title: string;
  posterUrl?: string;
  durationSeconds?: number;
  previewSpriteUrl?: string;
  sources: VideoSource[];
  embedUrl?: string;
  trailerYoutubeId?: string;
  mirrors: { label: string; url: string; provider: string }[];
}

export interface WatchProgressEntry {
  slug: string;
  source?: ContentSource;
  title: string;
  posterUrl: string;
  type: MediaType;
  season?: number;
  episode?: number;
  positionSeconds: number;
  durationSeconds: number;
  updatedAt: number;
  watchedEpisodes: string[]; // e.g. ["1:1", "1:2"]
  episodePositions?: Record<string, number>; // e.g. { "1:1": 1240 }
  totalSeasons?: number;
  lastEpisodeCountInSeason?: number;
}

export interface LastDroppedCast {
  slug?: string;
  source?: ContentSource;
  mediaType?: MediaType;
  season?: number;
  episode?: number;
  totalSeasons?: number;
  title: string;
  subtitle?: string;
  posterUrl?: string;
  positionSeconds: number;
  durationSeconds: number;
  quality: string;
  url?: string;
  mimeType?: string;
  youtubeVideoId?: string;
  embedUrl?: string;
  droppedAt: number;
  reason?: string;
}

export interface LanCastDevice {
  id: string;
  name: string;
  host: string;
  port: number;
  model?: string;
}

export interface CastSessionState {
  available: boolean;
  connected: boolean;
  connecting: boolean;
  reconnecting?: boolean;
  deviceName: string | null;
  playerState: 'IDLE' | 'PLAYING' | 'PAUSED' | 'BUFFERING';
  currentTime: number;
  duration: number;
  volume: number; // 0 to 1
  muted: boolean;
  quality: string;
  mediaTitle: string | null;
  posterUrl?: string;
  slug?: string;
  mediaType?: MediaType;
  season?: number;
  episode?: number;
  statusNotice?: string | null;
  lastDroppedCast?: LastDroppedCast | null;
  lanCastAvailable?: boolean;
  lanDevices?: LanCastDevice[];
  lanScanning?: boolean;
  pendingAutoNext?: {
    season: number;
    episode: number;
    title: string;
    subtitle: string;
    countdownSeconds: number;
  } | null;
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Eye, Film, Heart, Loader2, LogOut, Play, RotateCw, Tv } from 'lucide-react';
import { BottomNav } from './components/BottomNav';
import { CastDialog } from './components/CastDialog';
import { CastMiniBar } from './components/CastMiniBar';
import { GenreBar } from './components/GenreBar';
import { MediaCard } from './components/MediaCard';
import { MediaDetailModal } from './components/MediaDetailModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { SearchModal } from './components/SearchModal';
import { SettingsModal } from './components/SettingsModal';
import { TopBar, type NavTab } from './components/TopBar';
import { VideoPlayerModal } from './components/VideoPlayerModal';
import {
  fetchCatalog,
  fetchGenres,
  fetchHomeFeed,
  fetchMediaDetail,
  resolveVideoStream,
} from './services/api';
import { castManager } from './services/castManager';
import {
  applyThemeForSource,
  epKey,
  getSavedPositionForItem,
  loadContentSource,
  loadFavorites,
  loadProgressMap,
  saveContentSource,
  saveFavorites,
  saveProgressMap,
} from './services/storage';
import type {
  CastSessionState,
  ContentSource,
  EpisodeItem,
  GenreOption,
  MediaDetail,
  MediaItem,
  MediaType,
  ResolvedVideo,
  SortOption,
  WatchProgressEntry,
} from './types';

export default function App() {
  const [contentSource, setContentSource] = useState<ContentSource>(() => loadContentSource());
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [genres, setGenres] = useState<GenreOption[]>([]);
  const [homeFeed, setHomeFeed] = useState<{
    fresh: MediaItem[];
    popularMovies: MediaItem[];
    popularSeries: MediaItem[];
  } | null>(null);
  const [homeLoading, setHomeLoading] = useState(true);
  const [homeError, setHomeError] = useState<string | null>(null);

  // Catalog state for Filmek / Sorozatok
  const [selectedGenre, setSelectedGenre] = useState('');
  const [selectedSort, setSelectedSort] = useState<SortOption>('friss');
  const [showGenreModal, setShowGenreModal] = useState(false);
  const [catalogItems, setCatalogItems] = useState<MediaItem[]>([]);
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogHasMore, setCatalogHasMore] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  // Favorites & Progress
  const [favoritesList, setFavoritesList] = useState<MediaItem[]>(() => loadFavorites());
  const [progressMap, setProgressMap] = useState<Record<string, WatchProgressEntry>>(() =>
    loadProgressMap()
  );
  const [favFilter, setFavFilter] = useState<'all' | 'movie' | 'series'>('all');

  // Modals & Players
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<MediaItem | null>(null);
  const [playerState, setPlayerState] = useState<{
    detail: MediaDetail;
    season?: number;
    episode?: number;
    isPreview?: boolean;
  } | null>(null);

  const [castState, setCastState] = useState<CastSessionState>(() => castManager.getState());
  const [castModal, setCastModal] = useState<{
    open: boolean;
    source?: ContentSource;
    slug?: string;
    mediaType?: MediaType;
    season?: number;
    episode?: number;
    totalSeasons?: number;
    title: string;
    subtitle?: string;
    posterUrl?: string;
    resolved: ResolvedVideo | null;
    resolving: boolean;
    startPosition?: number;
  }>({
    open: false,
    title: '',
    resolved: null,
    resolving: false,
  });

  const [exitToastVisible, setExitToastVisible] = useState(false);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const backArmedRef = useRef(false);
  const backArmTimerRef = useRef<number | null>(null);

  useEffect(() => castManager.subscribe(setCastState), []);

  useEffect(() => {
    applyThemeForSource(contentSource);
  }, [contentSource]);

  useEffect(() => {
    const syncProgress = () => {
      setProgressMap(loadProgressMap());
    };
    window.addEventListener('jmtv-progress-updated', syncProgress);
    return () => window.removeEventListener('jmtv-progress-updated', syncProgress);
  }, []);

  const sourceFavorites = useMemo(
    () => favoritesList.filter((f) => (f.source || 'jobbmintatv') === contentSource),
    [favoritesList, contentSource]
  );

  const favoriteSlugs = useMemo(
    () => new Set(sourceFavorites.map((f) => f.slug)),
    [sourceFavorites]
  );

  const toggleFavorite = useCallback(
    (item: MediaItem) => {
      const itemSource: ContentSource = item.source || contentSource;
      const normalizedItem: MediaItem = { ...item, source: itemSource };
      setFavoritesList((prev) => {
        const exists = prev.some(
          (x) => x.slug === item.slug && (x.source || 'jobbmintatv') === itemSource
        );
        const next = exists
          ? prev.filter((x) => !(x.slug === item.slug && (x.source || 'jobbmintatv') === itemSource))
          : [normalizedItem, ...prev];
        saveFavorites(next);
        return next;
      });
    },
    [contentSource]
  );

  const updateProgress = useCallback(
    (
      detail: MediaDetail,
      season: number | undefined,
      episode: number | undefined,
      positionSeconds: number,
      durationSeconds: number
    ) => {
      setProgressMap((prev) => {
        const existing = prev[detail.slug];
        const nextEpisodePositions = { ...(existing?.episodePositions || {}) };
        if (season && episode && positionSeconds > 0) {
          nextEpisodePositions[epKey(season, episode)] = Math.floor(positionSeconds);
        }
        const nextEntry: WatchProgressEntry = {
          slug: detail.slug,
          source: detail.source || contentSource,
          title: detail.title,
          posterUrl: detail.posterUrl,
          type: detail.type,
          season: season ?? existing?.season,
          episode: episode ?? existing?.episode,
          positionSeconds,
          durationSeconds: durationSeconds || existing?.durationSeconds || 0,
          updatedAt: Date.now(),
          watchedEpisodes: existing?.watchedEpisodes || [],
          episodePositions: nextEpisodePositions,
          totalSeasons: detail.seasons.length || existing?.totalSeasons,
        };
        const next = { ...prev, [detail.slug]: nextEntry };
        saveProgressMap(next);
        return next;
      });
    },
    [contentSource]
  );

  const markEpisodeWatched = useCallback(
    (detail: MediaDetail, season?: number, episode?: number, forceToggle = false) => {
      setProgressMap((prev) => {
        const existing = prev[detail.slug];
        const watchedSet = new Set(existing?.watchedEpisodes || []);
        const nextEpisodePositions = { ...(existing?.episodePositions || {}) };
        if (season && episode) {
          const key = epKey(season, episode);
          if (forceToggle && watchedSet.has(key)) {
            watchedSet.delete(key);
          } else {
            watchedSet.add(key);
            nextEpisodePositions[key] = 0;
          }
        }
        const nextEntry: WatchProgressEntry = {
          slug: detail.slug,
          source: detail.source || contentSource,
          title: detail.title,
          posterUrl: detail.posterUrl,
          type: detail.type,
          season: season ?? existing?.season,
          episode: episode ?? existing?.episode,
          positionSeconds: forceToggle ? existing?.positionSeconds || 0 : 0,
          durationSeconds: existing?.durationSeconds || 0,
          updatedAt: Date.now(),
          watchedEpisodes: Array.from(watchedSet),
          episodePositions: nextEpisodePositions,
          totalSeasons: detail.seasons.length || existing?.totalSeasons,
        };
        const next = { ...prev, [detail.slug]: nextEntry };
        saveProgressMap(next);
        return next;
      });
    },
    [contentSource]
  );

  const loadInitialData = useCallback(async () => {
    setHomeLoading(true);
    setHomeError(null);
    try {
      const [feed, genreList] = await Promise.all([
        fetchHomeFeed(contentSource),
        fetchGenres(contentSource),
      ]);
      setHomeFeed(feed);
      setGenres(genreList);
    } catch (err) {
      setHomeError((err as Error).message || 'Nem sikerült csatlakozni a szerverhez.');
    } finally {
      setHomeLoading(false);
    }
  }, [contentSource]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  const handleToggleSource = useCallback(() => {
    const next: ContentSource = contentSource === 'jobbmintatv' ? 'sorozatok' : 'jobbmintatv';
    saveContentSource(next);
    setContentSource(next);
    setActiveTab('home');
    setSelectedGenre('');
    setSelectedSort('friss');
    setFavFilter('all');
    setShowGenreModal(false);
    setSelectedItem(null);
    setSearchOpen(false);
    setCatalogItems([]);
    setCatalogPage(1);
    setCatalogHasMore(false);
    setHomeFeed(null);
  }, [contentSource]);

  // Load catalog when switching to Movies / Series or changing genre/sort
  useEffect(() => {
    if (activeTab !== 'movies' && activeTab !== 'series') return;
    let cancelled = false;
    setCatalogLoading(true);
    setCatalogError(null);
    setCatalogPage(1);

    (async () => {
      try {
        const data = await fetchCatalog({
          source: contentSource,
          type: contentSource === 'sorozatok' ? 'series' : activeTab === 'movies' ? 'movie' : 'series',
          genre: selectedGenre || undefined,
          sort: selectedSort,
          page: 1,
        });
        if (cancelled) return;
        setCatalogItems(data.items);
        setCatalogHasMore(data.hasMore);
      } catch (err) {
        if (!cancelled) {
          setCatalogError((err as Error).message || 'Nem sikerült betölteni a listát.');
        }
      } finally {
        if (!cancelled) setCatalogLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedGenre, selectedSort, contentSource]);

  const handleLoadMoreCatalog = async () => {
    if (catalogLoading || !catalogHasMore) return;
    const nextPage = catalogPage + 1;
    setCatalogLoading(true);
    try {
      const data = await fetchCatalog({
        source: contentSource,
        type: contentSource === 'sorozatok' ? 'series' : activeTab === 'movies' ? 'movie' : 'series',
        genre: selectedGenre || undefined,
        sort: selectedSort,
        page: nextPage,
      });
      setCatalogItems((prev) => {
        const existing = new Set(prev.map((x) => x.slug));
        return [...prev, ...data.items.filter((x) => !existing.has(x.slug))];
      });
      setCatalogPage(nextPage);
      setCatalogHasMore(data.hasMore);
    } catch {
      // ignore load more error
    } finally {
      setCatalogLoading(false);
    }
  };

  const continueWatching = useMemo(() => {
    return Object.values(progressMap)
      .filter((entry) => (entry.source || 'jobbmintatv') === contentSource)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 10);
  }, [progressMap, contentSource]);

  const spotlightItem = useMemo(() => {
    return homeFeed?.popularMovies[0] || homeFeed?.fresh[0] || null;
  }, [homeFeed]);

  const handleQuickSpotlightPlay = async (item: MediaItem, isPreview: boolean) => {
    try {
      const detail = await fetchMediaDetail(item.slug, item.source || contentSource);
      setPlayerState({
        detail,
        season: detail.type === 'series' ? detail.seasons[0] || 1 : undefined,
        episode: detail.type === 'series' ? 1 : undefined,
        isPreview,
      });
    } catch {
      setSelectedItem(item);
    }
  };

  const getNextEpisodeForPlayer = (): EpisodeItem | null => {
    if (!playerState || playerState.detail.type !== 'series') return null;
    const { detail, season = 1, episode = 1 } = playerState;
    const eps = detail.episodesBySeason[season] || [];
    const nextInSame = eps.find((e) => e.episode === episode + 1) || eps.find((e) => e.episode > episode);
    if (nextInSame) return nextInSame;
    const sIdx = detail.seasons.indexOf(season);
    if (sIdx !== -1 && sIdx + 1 < detail.seasons.length) {
      const nextSeason = detail.seasons[sIdx + 1];
      const nextSeasonEps = detail.episodesBySeason[nextSeason];
      if (nextSeasonEps && nextSeasonEps.length > 0) {
        return nextSeasonEps[0];
      }
      return {
        season: nextSeason,
        episode: 1,
        title: '1. rész',
        url: '',
      };
    }
    return null;
  };

  const filteredFavorites = useMemo(() => {
    if (contentSource === 'sorozatok' || favFilter === 'all') return sourceFavorites;
    return sourceFavorites.filter((f) => f.type === favFilter);
  }, [sourceFavorites, favFilter, contentSource]);

  const confirmExitApp = useCallback(() => {
    setExitConfirmOpen(false);
    setExitToastVisible(false);
    backArmedRef.current = false;
    if (backArmTimerRef.current !== null) {
      window.clearTimeout(backArmTimerRef.current);
      backArmTimerRef.current = null;
    }
    const exitPlugin = window.Capacitor?.Plugins?.JobbMintaCast?.exitApp;
    if (exitPlugin) {
      exitPlugin().catch(() => {});
    } else if (window.history.length > 1) {
      window.history.go(-2);
    }
  }, []);

  const handleAppBack = useCallback(() => {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (exitConfirmOpen) {
      setExitConfirmOpen(false);
      return;
    }
    if (settingsOpen) {
      setSettingsOpen(false);
      return;
    }
    if (castModal.open) {
      setCastModal((prev) => ({ ...prev, open: false }));
      return;
    }
    if (playerState) {
      setPlayerState(null);
      return;
    }
    if (searchOpen) {
      setSearchOpen(false);
      return;
    }
    if (showGenreModal) {
      setShowGenreModal(false);
      return;
    }
    if (selectedItem) {
      setSelectedItem(null);
      return;
    }
    if (activeTab !== 'home') {
      setActiveTab('home');
      return;
    }

    if (backArmedRef.current) {
      backArmedRef.current = false;
      if (backArmTimerRef.current !== null) {
        window.clearTimeout(backArmTimerRef.current);
        backArmTimerRef.current = null;
      }
      setExitToastVisible(false);
      setExitConfirmOpen(true);
      return;
    }

    backArmedRef.current = true;
    setExitToastVisible(true);
    if (backArmTimerRef.current !== null) {
      window.clearTimeout(backArmTimerRef.current);
    }
    backArmTimerRef.current = window.setTimeout(() => {
      backArmedRef.current = false;
      backArmTimerRef.current = null;
      setExitToastVisible(false);
    }, 3000);
  }, [
    exitConfirmOpen,
    settingsOpen,
    castModal.open,
    playerState,
    searchOpen,
    showGenreModal,
    selectedItem,
    activeTab,
  ]);

  const handleAppBackRef = useRef(handleAppBack);
  handleAppBackRef.current = handleAppBack;

  useEffect(() => {
    const onNativeBack = () => {
      handleAppBackRef.current();
    };
    window.addEventListener('jobbmintatvBack', onNativeBack);

    const isNative = Boolean(window.Capacitor?.isNativePlatform?.());
    let onPopState: (() => void) | null = null;
    if (!isNative) {
      if (!window.history.state?.jmtvSentinel) {
        window.history.pushState({ jmtvSentinel: true }, '');
      }
      onPopState = () => {
        window.history.pushState({ jmtvSentinel: true }, '');
        handleAppBackRef.current();
      };
      window.addEventListener('popstate', onPopState);
    }

    return () => {
      window.removeEventListener('jobbmintatvBack', onNativeBack);
      if (onPopState) {
        window.removeEventListener('popstate', onPopState);
      }
      if (backArmTimerRef.current !== null) {
        window.clearTimeout(backArmTimerRef.current);
      }
    };
  }, []);

  const showMiniBar =
    castState.connected ||
    Boolean(castState.reconnecting) ||
    Boolean(castState.lastDroppedCast) ||
    Boolean(castState.pendingAutoNext);

  return (
    <div
      className={`min-h-screen w-full overflow-x-clip bg-[var(--app-bg)] text-[#F4F5F7] ${
        showMiniBar ? 'pb-44 md:pb-28' : 'pb-20 md:pb-8'
      }`}
    >
      <TopBar
        activeTab={activeTab}
        contentSource={contentSource}
        onToggleSource={handleToggleSource}
        onTabChange={(tab) => {
          setActiveTab(tab);
          setSelectedItem(null);
        }}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenCastManager={() =>
          setCastModal((prev) => ({
            ...prev,
            open: true,
            title: prev.title || castState.mediaTitle || 'TV Átküldés',
          }))
        }
        onOpenSettings={() => setSettingsOpen(true)}
        castState={castState}
      />

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6">
        {activeTab === 'home' && (
          <div className="space-y-9">
            {homeLoading ? (
              <div className="flex flex-col items-center justify-center gap-3 py-28 text-sm text-[#9CA3AF]">
                <Loader2 className="h-7 w-7 animate-spin text-[var(--app-accent)]" />
                <span>
                  {contentSource === 'sorozatok'
                    ? 'Sorozatok.net kínálat betöltése...'
                    : 'JobbMintATv kínálat betöltése...'}
                </span>
              </div>
            ) : homeError ? (
              <div className="rounded-2xl border border-white/[0.08] bg-[var(--app-surface)] p-8 text-center space-y-4">
                <p className="text-sm text-rose-400">{homeError}</p>
                <button
                  type="button"
                  onClick={loadInitialData}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--app-accent)] px-5 text-sm font-semibold text-white"
                >
                  <RotateCw className="h-4 w-4" />
                  <span>Újrapróbálás</span>
                </button>
              </div>
            ) : (
              <>
                {/* Spotlight Hero */}
                {spotlightItem && (
                  <section className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[var(--app-surface)]">
                    <div className="grid grid-cols-1 md:grid-cols-[1fr_280px] items-stretch">
                      <div className="flex flex-col justify-between p-5 sm:p-8">
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-2 text-xs font-medium text-[#9CA3AF] tabular-nums">
                            <span className="text-[var(--app-accent)] font-semibold">Kiemelt</span>
                            <span aria-hidden="true">·</span>
                            <span>{spotlightItem.type === 'series' ? 'Sorozat' : 'Film'}</span>
                            {spotlightItem.year && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{spotlightItem.year}</span>
                              </>
                            )}
                            {spotlightItem.imdb && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#F59E0B] font-semibold">
                                  IMDb {spotlightItem.imdb}
                                </span>
                              </>
                            )}
                          </div>

                          <h1 className="font-display text-2xl sm:text-4xl font-bold text-white leading-tight [text-wrap:balance]">
                            {spotlightItem.title}
                          </h1>

                          {spotlightItem.originalTitle && (
                            <p className="text-sm text-[#9CA3AF]">{spotlightItem.originalTitle}</p>
                          )}
                        </div>

                        <div className="mt-6 flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => handleQuickSpotlightPlay(spotlightItem, false)}
                            className="flex min-h-[48px] items-center gap-2 rounded-xl bg-[var(--app-accent)] px-5 text-sm font-semibold text-white transition-colors hover:bg-[var(--app-accent-hover)]"
                          >
                            <Play className="h-4 w-4 fill-current" />
                            <span>Lejátszás</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleQuickSpotlightPlay(spotlightItem, true)}
                            className="flex min-h-[48px] items-center gap-2 rounded-xl border border-white/[0.12] bg-[var(--app-surface-2)] px-4 text-sm font-medium text-white hover:bg-white/[0.12]"
                          >
                            <Eye className="h-4 w-4" />
                            <span>Előnézet</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setSelectedItem(spotlightItem)}
                            className="flex min-h-[48px] items-center gap-1.5 rounded-xl px-4 text-sm font-medium text-[#D1D5DB] hover:bg-white/[0.06] hover:text-white"
                          >
                            <span>Részletek</span>
                            <ChevronRight className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      <div className="hidden md:block relative overflow-hidden">
                        <img
                          src={spotlightItem.posterUrl}
                          alt={spotlightItem.title}
                          referrerPolicy="no-referrer"
                          className="h-full w-full max-h-[300px] object-cover"
                        />
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[var(--app-surface)] via-transparent to-transparent" />
                      </div>
                    </div>
                  </section>
                )}

                {/* Continue Watching Shelf */}
                {continueWatching.length > 0 && (
                  <section className="space-y-3.5">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-lg sm:text-xl font-semibold text-white">
                        Folytatás
                      </h2>
                      <span className="text-xs text-[#9CA3AF]">Legutóbb nézett</span>
                    </div>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                      {continueWatching.slice(0, 5).map((entry) => {
                        const entrySource = entry.source || contentSource;
                        const item: MediaItem = {
                          slug: entry.slug,
                          source: entrySource,
                          title: entry.title,
                          type: entry.type,
                          posterUrl: entry.posterUrl,
                          url:
                            entrySource === 'sorozatok'
                              ? `https://sorozatok.net/${entry.slug}`
                              : `https://jobbmintatv.pro/online/${entry.slug}/`,
                        };
                        return (
                          <div key={entry.slug} className="space-y-1">
                            <MediaCard
                              item={item}
                              isFavorite={favoriteSlugs.has(entry.slug)}
                              progress={entry}
                              onSelect={(it) => setSelectedItem(it)}
                              onToggleFavorite={toggleFavorite}
                            />
                            {entry.type === 'series' && entry.season && entry.episode && (
                              <p className="text-[11px] font-medium text-[var(--app-accent)] tabular-nums">
                                {entry.season}. évad · {entry.episode}. rész
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Fresh Updates */}
                {homeFeed?.fresh && homeFeed.fresh.length > 0 && (
                  <section className="space-y-3.5">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-lg sm:text-xl font-semibold text-white">
                        {contentSource === 'sorozatok' ? 'Friss sorozatok' : 'Friss feltöltések'}
                      </h2>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedGenre('');
                          setSelectedSort('friss');
                          setActiveTab(contentSource === 'sorozatok' ? 'series' : 'movies');
                        }}
                        className="flex min-h-[40px] items-center gap-1 text-xs font-medium text-[#9CA3AF] hover:text-white"
                      >
                        <span>
                          {contentSource === 'sorozatok' ? 'Összes sorozat' : 'Összes film'}
                        </span>
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                      {homeFeed.fresh.slice(0, 12).map((item) => (
                        <MediaCard
                          key={item.slug}
                          item={item}
                          isFavorite={favoriteSlugs.has(item.slug)}
                          progress={
                            (progressMap[item.slug]?.source || 'jobbmintatv') ===
                            (item.source || contentSource)
                              ? progressMap[item.slug]
                              : undefined
                          }
                          onSelect={setSelectedItem}
                          onToggleFavorite={toggleFavorite}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {/* Popular Movies / Featured Series */}
                {homeFeed?.popularMovies && homeFeed.popularMovies.length > 0 && (
                  <section className="space-y-3.5">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-lg sm:text-xl font-semibold text-white">
                        {contentSource === 'sorozatok' ? 'Kiemelt sorozatok' : 'Népszerű filmek'}
                      </h2>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedGenre('');
                          setSelectedSort('nepszeru');
                          setActiveTab(contentSource === 'sorozatok' ? 'series' : 'movies');
                        }}
                        className="flex min-h-[40px] items-center gap-1 text-xs font-medium text-[#9CA3AF] hover:text-white"
                      >
                        <span>
                          {contentSource === 'sorozatok'
                            ? 'Sorozatok böngészése'
                            : 'Filmek böngészése'}
                        </span>
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                      {homeFeed.popularMovies.slice(0, 12).map((item) => (
                        <MediaCard
                          key={item.slug}
                          item={item}
                          isFavorite={favoriteSlugs.has(item.slug)}
                          progress={
                            (progressMap[item.slug]?.source || 'jobbmintatv') ===
                            (item.source || contentSource)
                              ? progressMap[item.slug]
                              : undefined
                          }
                          onSelect={setSelectedItem}
                          onToggleFavorite={toggleFavorite}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {/* Popular Series / Trending Series */}
                {homeFeed?.popularSeries && homeFeed.popularSeries.length > 0 && (
                  <section className="space-y-3.5">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-lg sm:text-xl font-semibold text-white">
                        {contentSource === 'sorozatok' ? 'Felkapott sorozatok' : 'Népszerű sorozatok'}
                      </h2>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedGenre('');
                          setSelectedSort('nepszeru');
                          setActiveTab('series');
                        }}
                        className="flex min-h-[40px] items-center gap-1 text-xs font-medium text-[#9CA3AF] hover:text-white"
                      >
                        <span>Sorozatok böngészése</span>
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                      {homeFeed.popularSeries.slice(0, 12).map((item) => (
                        <MediaCard
                          key={item.slug}
                          item={item}
                          isFavorite={favoriteSlugs.has(item.slug)}
                          progress={
                            (progressMap[item.slug]?.source || 'jobbmintatv') ===
                            (item.source || contentSource)
                              ? progressMap[item.slug]
                              : undefined
                          }
                          onSelect={setSelectedItem}
                          onToggleFavorite={toggleFavorite}
                        />
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        )}

        {(activeTab === 'movies' || activeTab === 'series') && (
          <div className="space-y-6">
            <div className="flex items-center justify-between gap-4">
              <h1 className="font-display text-2xl font-bold text-white flex items-center gap-2.5">
                {activeTab === 'movies' && contentSource !== 'sorozatok' ? (
                  <Film className="h-6 w-6 text-[var(--app-accent)]" />
                ) : (
                  <Tv className="h-6 w-6 text-[var(--app-accent)]" />
                )}
                <span>
                  {activeTab === 'movies' && contentSource !== 'sorozatok' ? 'Filmek' : 'Sorozatok'}
                </span>
              </h1>
            </div>

            <GenreBar
              genres={genres}
              selectedGenre={selectedGenre}
              selectedSort={selectedSort}
              onGenreChange={setSelectedGenre}
              onSortChange={setSelectedSort}
              showAllModal={showGenreModal}
              onToggleAllModal={setShowGenreModal}
            />

            {catalogLoading && catalogItems.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-20 text-sm text-[#9CA3AF]">
                <Loader2 className="h-6 w-6 animate-spin text-[var(--app-accent)]" />
                <span>Lista betöltése...</span>
              </div>
            ) : catalogError ? (
              <div className="py-16 text-center text-sm text-rose-400">{catalogError}</div>
            ) : catalogItems.length === 0 ? (
              <div className="py-16 text-center text-sm text-[#9CA3AF]">
                Ebben a műfajban jelenleg nincs találat.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {catalogItems.map((item) => (
                    <MediaCard
                      key={item.slug}
                      item={item}
                      isFavorite={favoriteSlugs.has(item.slug)}
                      progress={
                        (progressMap[item.slug]?.source || 'jobbmintatv') ===
                        (item.source || contentSource)
                          ? progressMap[item.slug]
                          : undefined
                      }
                      onSelect={setSelectedItem}
                      onToggleFavorite={toggleFavorite}
                    />
                  ))}
                </div>

                {catalogHasMore && (
                  <div className="flex justify-center pt-4">
                    <button
                      type="button"
                      onClick={handleLoadMoreCatalog}
                      disabled={catalogLoading}
                      className="flex min-h-[48px] items-center gap-2 rounded-xl border border-white/[0.12] bg-[var(--app-surface)] px-6 text-sm font-semibold text-white hover:bg-[var(--app-surface-2)] disabled:opacity-50"
                    >
                      {catalogLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                      <span>További találatok betöltése</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === 'favorites' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="font-display text-2xl font-bold text-white flex items-center gap-2.5">
                <Heart className="h-6 w-6 fill-[var(--app-accent)] text-[var(--app-accent)]" />
                <span>Kedvencek</span>
              </h1>

              {contentSource !== 'sorozatok' && (
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      { id: 'all', label: 'Mind' },
                      { id: 'movie', label: 'Filmek' },
                      { id: 'series', label: 'Sorozatok' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFavFilter(opt.id)}
                      className={`min-h-[40px] rounded-lg px-3.5 text-xs font-medium transition-colors ${
                        favFilter === opt.id
                          ? 'bg-[var(--app-accent)] text-white'
                          : 'bg-[var(--app-surface)] text-[#9CA3AF] hover:text-white border border-white/[0.06]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {filteredFavorites.length === 0 ? (
              <div className="rounded-2xl border border-white/[0.08] bg-[var(--app-surface)] px-6 py-16 text-center space-y-3">
                <Heart className="mx-auto h-9 w-9 text-white/25" />
                <p className="text-sm text-[#9CA3AF]">
                  {contentSource === 'sorozatok'
                    ? 'Még nincs mentett kedvenc sorozatod. Koppints a szív ikonra bármelyik sorozatnál!'
                    : 'Még nincs mentett kedvenced. Koppints a szív ikonra bármelyik filmnél vagy sorozatnál!'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                {filteredFavorites.map((item) => (
                  <MediaCard
                    key={item.slug}
                    item={item}
                    isFavorite={true}
                    progress={
                      (progressMap[item.slug]?.source || 'jobbmintatv') ===
                      (item.source || contentSource)
                        ? progressMap[item.slug]
                        : undefined
                    }
                    onSelect={setSelectedItem}
                    onToggleFavorite={toggleFavorite}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      <CastMiniBar
        castState={castState}
        onOpenCastDialog={() =>
          setCastModal((prev) => ({
            ...prev,
            open: true,
            title: prev.title || castState.mediaTitle || 'TV Átküldés',
          }))
        }
      />

      <BottomNav
        activeTab={activeTab}
        contentSource={contentSource}
        onTabChange={(tab) => {
          setActiveTab(tab);
          setSelectedItem(null);
        }}
        favoritesCount={sourceFavorites.length}
      />

      <SearchModal
        open={searchOpen}
        contentSource={contentSource}
        onClose={() => setSearchOpen(false)}
        favorites={favoriteSlugs}
        progressMap={progressMap}
        onSelect={(it) => {
          setSearchOpen(false);
          setSelectedItem(it);
        }}
        onToggleFavorite={toggleFavorite}
      />

      {selectedItem && (
        <MediaDetailModal
          item={selectedItem}
          contentSource={contentSource}
          isFavorite={favoriteSlugs.has(selectedItem.slug)}
          progress={
            (progressMap[selectedItem.slug]?.source || 'jobbmintatv') ===
            (selectedItem.source || contentSource)
              ? progressMap[selectedItem.slug]
              : undefined
          }
          onClose={() => setSelectedItem(null)}
          onToggleFavorite={toggleFavorite}
          onPlay={(detail, season, episode, isPreview) =>
            setPlayerState({ detail, season, episode, isPreview })
          }
          onCast={(detail, resolved, resolving, season, episode) =>
            setCastModal({
              open: true,
              source: detail.source || contentSource,
              slug: detail.slug,
              mediaType: detail.type,
              season,
              episode,
              totalSeasons: detail.seasons.length,
              title: detail.title,
              subtitle: season && episode ? `${season}. évad ${episode}. rész` : undefined,
              posterUrl: detail.posterUrl,
              resolved,
              resolving,
              startPosition: getSavedPositionForItem(progressMap[detail.slug], season, episode),
            })
          }
          onToggleEpisodeWatched={(detail, season, episode) =>
            markEpisodeWatched(detail, season, episode, true)
          }
          onSelectRelated={(rel) => setSelectedItem(rel)}
        />
      )}

      {playerState && (
        <VideoPlayerModal
          open={true}
          detail={playerState.detail}
          season={playerState.season}
          episode={playerState.episode}
          initialPosition={
            playerState.isPreview
              ? 0
              : getSavedPositionForItem(
                  progressMap[playerState.detail.slug],
                  playerState.season,
                  playerState.episode
                )
          }
          isPreviewMode={playerState.isPreview}
          nextEpisode={getNextEpisodeForPlayer()}
          onClose={() => setPlayerState(null)}
          onProgressUpdate={(pos, dur) =>
            updateProgress(playerState.detail, playerState.season, playerState.episode, pos, dur)
          }
          onMarkWatched={(s, e) => markEpisodeWatched(playerState.detail, s, e, false)}
          onPlayNextEpisode={() => {
            const nextEp = getNextEpisodeForPlayer();
            if (!nextEp) return;
            setPlayerState({
              detail: playerState.detail,
              season: nextEp.season,
              episode: nextEp.episode,
              isPreview: false,
            });
          }}
          onOpenCast={async (resolvedFromPlayer, pos) => {
            const activeSource = playerState.detail.source || contentSource;
            const epUrl =
              playerState.season && playerState.episode
                ? playerState.detail.episodesBySeason[playerState.season]?.find(
                    (e) => e.episode === playerState.episode
                  )?.url
                : undefined;
            const baseCastInfo = {
              open: true,
              source: activeSource,
              slug: playerState.detail.slug,
              mediaType: playerState.detail.type,
              season: playerState.season,
              episode: playerState.episode,
              totalSeasons: playerState.detail.seasons.length,
              title: playerState.detail.title,
              subtitle:
                playerState.season && playerState.episode
                  ? `${playerState.season}. évad ${playerState.episode}. rész`
                  : undefined,
              posterUrl: playerState.detail.posterUrl,
              startPosition: pos,
            };
            if (resolvedFromPlayer) {
              setCastModal({
                ...baseCastInfo,
                resolved: resolvedFromPlayer,
                resolving: false,
              });
              return;
            }
            setCastModal({
              ...baseCastInfo,
              resolved: null,
              resolving: true,
            });
            try {
              const res = await resolveVideoStream({
                source: activeSource,
                slug: playerState.detail.slug,
                season: playerState.season,
                episode: playerState.episode,
                episodeUrl: epUrl,
              });
              setCastModal((prev) => ({ ...prev, resolved: res, resolving: false }));
            } catch {
              setCastModal((prev) => ({ ...prev, resolving: false }));
            }
          }}
        />
      )}

      <CastDialog
        open={castModal.open}
        onClose={() => setCastModal((prev) => ({ ...prev, open: false }))}
        title={castModal.title}
        subtitle={castModal.subtitle}
        posterUrl={castModal.posterUrl}
        resolvedVideo={castModal.resolved}
        resolving={castModal.resolving}
        startPosition={castModal.startPosition}
        mediaContext={{
          source: castModal.source || contentSource,
          slug: castModal.slug,
          mediaType: castModal.mediaType,
          season: castModal.season,
          episode: castModal.episode,
          totalSeasons: castModal.totalSeasons,
        }}
      />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onApiBaseSaved={loadInitialData}
      />

      {exitToastVisible && (
        <div className="pointer-events-none fixed bottom-24 left-1/2 z-50 -translate-x-1/2 md:bottom-8">
          <div className="rounded-xl border border-white/[0.12] bg-[var(--app-surface)]/95 px-4 py-2.5 text-xs font-medium text-white shadow-xl backdrop-blur-md">
            Húzd vissza még egyszer a kilépéshez
          </div>
        </div>
      )}

      {exitConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setExitConfirmOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[var(--app-surface)] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 text-white">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--app-accent)]/15 text-[var(--app-accent)]">
                <LogOut className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-display text-base font-semibold">Kilépés</h2>
                <p className="text-xs text-[#9CA3AF]">
                  {contentSource === 'sorozatok' ? 'Sorozatok' : 'JobbMintATv'}
                </p>
              </div>
            </div>

            <p className="text-sm text-[#D1D5DB]">
              Biztosan ki szeretnél lépni az alkalmazásból?
            </p>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setExitConfirmOpen(false)}
                className="flex-1 min-h-[44px] rounded-xl border border-white/[0.1] bg-[var(--app-surface-2)] px-4 text-sm font-medium text-white hover:bg-white/[0.1]"
              >
                Nem
              </button>
              <button
                type="button"
                onClick={confirmExitApp}
                className="flex-1 min-h-[44px] rounded-xl bg-[var(--app-accent)] px-4 text-sm font-semibold text-white hover:bg-[var(--app-accent-hover)]"
              >
                Igen
              </button>
            </div>
          </div>
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}

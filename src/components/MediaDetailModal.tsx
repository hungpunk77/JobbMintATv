import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Cast,
  Check,
  CheckCircle2,
  Eye,
  Film,
  Heart,
  Loader2,
  Play,
  Tv,
} from 'lucide-react';
import { fetchMediaDetail, fetchSeasonEpisodes, resolveVideoStream } from '../services/api';
import { epKey, getRecommendedEpisode, getSavedPositionForItem } from '../services/storage';
import type {
  ContentSource,
  EpisodeItem,
  MediaDetail,
  MediaItem,
  ResolvedVideo,
  WatchProgressEntry,
} from '../types';

function isSafeHttpUrl(raw?: string): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatShortTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${m}:${String(rem).padStart(2, '0')}`;
}

interface MediaDetailModalProps {
  item: MediaItem;
  contentSource: ContentSource;
  isFavorite: boolean;
  progress?: WatchProgressEntry;
  onClose: () => void;
  onToggleFavorite: (item: MediaItem) => void;
  onPlay: (detail: MediaDetail, season?: number, episode?: number, isPreview?: boolean) => void;
  onCast: (
    detail: MediaDetail,
    resolved: ResolvedVideo | null,
    resolving: boolean,
    season?: number,
    episode?: number
  ) => void;
  onToggleEpisodeWatched: (detail: MediaDetail, season: number, episode: number) => void;
  onSelectRelated: (item: MediaItem) => void;
}

export function MediaDetailModal({
  item,
  contentSource,
  isFavorite,
  progress,
  onClose,
  onToggleFavorite,
  onPlay,
  onCast,
  onToggleEpisodeWatched,
  onSelectRelated,
}: MediaDetailModalProps) {
  const effectiveSource = item.source || contentSource;
  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<number>(progress?.season || 1);
  const [episodes, setEpisodes] = useState<EpisodeItem[]>([]);
  const [loadingSeason, setLoadingSeason] = useState(false);
  const [previewVideo, setPreviewVideo] = useState<ResolvedVideo | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [showInlinePreview, setShowInlinePreview] = useState(false);
  const [posterErr, setPosterErr] = useState(false);

  useEffect(() => {
    setLoading(true);
    setError(null);
    setDetail(null);
    setShowInlinePreview(false);
    setPreviewVideo(null);
    setPosterErr(false);

    let cancelled = false;
    (async () => {
      try {
        const data = await fetchMediaDetail(item.slug, effectiveSource);
        if (cancelled) return;
        setDetail(data);
        const initSeason =
          progress?.season && data.seasons.includes(progress.season)
            ? progress.season
            : data.seasons[0] || 1;
        setSelectedSeason(initSeason);
        if (data.episodesBySeason[initSeason]) {
          setEpisodes(data.episodesBySeason[initSeason]);
        } else if (data.seasons.length > 0) {
          const eps = await fetchSeasonEpisodes(item.slug, initSeason, effectiveSource);
          if (!cancelled) {
            data.episodesBySeason[initSeason] = eps;
            setEpisodes(eps);
          }
        }
      } catch (err) {
        if (!cancelled) setError((err as Error).message || 'Nem sikerült betölteni az adatlapot.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [item.slug, effectiveSource]);

  const handleSeasonSelect = async (seasonNum: number) => {
    if (!detail) return;
    setSelectedSeason(seasonNum);
    if (detail.episodesBySeason[seasonNum]) {
      setEpisodes(detail.episodesBySeason[seasonNum]);
      return;
    }
    setLoadingSeason(true);
    try {
      const eps = await fetchSeasonEpisodes(detail.slug, seasonNum, detail.source || effectiveSource);
      detail.episodesBySeason[seasonNum] = eps;
      setEpisodes(eps);
    } catch {
      setEpisodes([]);
    } finally {
      setLoadingSeason(false);
    }
  };

  const recommended = detail ? getRecommendedEpisode(detail, progress) : null;
  const recommendedSavedPos = detail
    ? getSavedPositionForItem(
        progress,
        detail.type === 'series' ? recommended?.season : undefined,
        detail.type === 'series' ? recommended?.episode : undefined
      )
    : 0;
  const watchedSet = new Set(progress?.watchedEpisodes || []);

  const findEpisodeUrl = (s?: number, e?: number): string | undefined => {
    if (!detail || !s || !e) return undefined;
    return detail.episodesBySeason[s]?.find((ep) => ep.episode === e)?.url;
  };

  const handleOpenInlinePreview = async () => {
    if (!detail) return;
    if (showInlinePreview) {
      setShowInlinePreview(false);
      return;
    }
    setShowInlinePreview(true);
    if (previewVideo) return;
    setLoadingPreview(true);
    try {
      const s = detail.type === 'series' ? recommended?.season || selectedSeason : undefined;
      const e = detail.type === 'series' ? recommended?.episode || 1 : undefined;
      const res = await resolveVideoStream({
        slug: detail.slug,
        season: s,
        episode: e,
        episodeUrl: findEpisodeUrl(s, e),
        source: detail.source || effectiveSource,
      });
      setPreviewVideo(res);
    } catch {
      // Fallback handled in UI
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleTriggerCast = async (s?: number, e?: number) => {
    if (!detail) return;
    onCast(detail, null, true, s, e);
    try {
      const res = await resolveVideoStream({
        slug: detail.slug,
        season: s,
        episode: e,
        episodeUrl: findEpisodeUrl(s, e),
        source: detail.source || effectiveSource,
      });
      onCast(detail, res, false, s, e);
    } catch {
      onCast(detail, null, false, s, e);
    }
  };

  const previewSource =
    previewVideo?.sources.find((s) => s.height <= 480 && s.mimeType.includes('mp4')) ||
    previewVideo?.sources.find((s) => s.mimeType.includes('mp4')) ||
    previewVideo?.sources.find((s) => s.height <= 480 && !s.mimeType.includes('webm')) ||
    previewVideo?.sources[0];

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-[var(--app-bg)]">
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-white/[0.08] bg-[var(--app-bg)]/90 px-4 backdrop-blur-md pt-safe">
        <button
          type="button"
          onClick={onClose}
          className="flex h-11 items-center gap-2 rounded-xl pr-3 text-sm font-medium text-white hover:text-[var(--app-accent)]"
        >
          <ArrowLeft className="h-5 w-5" />
          <span>Vissza</span>
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onToggleFavorite(item)}
            aria-label={isFavorite ? 'Eltávolítás a kedvencekből' : 'Kedvencekhez adás'}
            className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
          >
            <Heart
              className={`h-5 w-5 ${isFavorite ? 'fill-[var(--app-accent)] text-[var(--app-accent)]' : ''}`}
            />
          </button>

          {detail && (
            <button
              type="button"
              onClick={() =>
                handleTriggerCast(
                  detail.type === 'series' ? recommended?.season : undefined,
                  detail.type === 'series' ? recommended?.episode : undefined
                )
              }
              aria-label="Átküldés TV-re"
              className="flex h-11 items-center gap-1.5 rounded-xl bg-[var(--app-accent)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--app-accent-hover)]"
            >
              <Cast className="h-4 w-4" />
              <span>TV Cast</span>
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6 pb-20">
        {loading ? (
          <div className="flex flex-col items-center justify-center gap-3 py-24 text-sm text-[#9CA3AF]">
            <Loader2 className="h-7 w-7 animate-spin text-[var(--app-accent)]" />
            <span>Adatlap betöltése...</span>
          </div>
        ) : error || !detail ? (
          <div className="py-16 text-center space-y-3">
            <p className="text-sm text-rose-400">{error || 'Az adatlap nem érhető el.'}</p>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl bg-[var(--app-surface-2)] px-5 text-sm font-medium text-white"
            >
              Vissza a listához
            </button>
          </div>
        ) : (
          <div className="space-y-8">
            {/* Hero / Top Section */}
            <div className="grid grid-cols-1 gap-6 md:grid-cols-[240px_1fr] items-start">
              <div className="mx-auto w-48 md:w-full aspect-[2/3] overflow-hidden rounded-2xl border border-white/[0.08] bg-[var(--app-surface)]">
                {!posterErr && detail.posterUrl ? (
                  <img
                    src={detail.posterUrl}
                    alt={detail.title}
                    referrerPolicy="no-referrer"
                    onError={() => setPosterErr(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[var(--app-surface-2)] to-[var(--app-bg)] p-4 text-center">
                    {detail.type === 'series' ? (
                      <Tv className="mb-2 h-10 w-10 text-white/30" />
                    ) : (
                      <Film className="mb-2 h-10 w-10 text-white/30" />
                    )}
                    <span className="text-xs text-white/60">{detail.title}</span>
                  </div>
                )}
              </div>

              <div className="space-y-4">
                <div>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight [text-wrap:balance]">
                    {detail.title}
                  </h1>
                  {detail.originalTitle && (
                    <p className="mt-1 text-sm text-[#9CA3AF]">{detail.originalTitle}</p>
                  )}

                  <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-sm text-[#D1D5DB] tabular-nums">
                    <span>{detail.type === 'series' ? 'Sorozat' : 'Film'}</span>
                    {detail.year && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{detail.year}</span>
                      </>
                    )}
                    {detail.imdb && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-[#F59E0B]">IMDb {detail.imdb}</span>
                      </>
                    )}
                    {detail.ageRating && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{detail.ageRating}+</span>
                      </>
                    )}
                    {detail.genres.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#9CA3AF]">
                          {detail.genres.map((g) => g.label).join(', ')}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* Primary Action Bar */}
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      onPlay(
                        detail,
                        detail.type === 'series' ? recommended?.season : undefined,
                        detail.type === 'series' ? recommended?.episode : undefined,
                        false
                      )
                    }
                    className="flex min-h-[48px] flex-1 sm:flex-none items-center justify-center gap-2 rounded-xl bg-[var(--app-accent)] px-6 text-sm font-semibold text-white transition-colors hover:bg-[var(--app-accent-hover)] active:scale-[0.99]"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    <span>
                      {detail.type === 'series' && recommended
                        ? recommended.isResume && recommendedSavedPos > 15
                          ? `Folytatás: ${recommended.season}. évad ${recommended.episode}. rész (${formatShortTime(recommendedSavedPos)})`
                          : `Lejátszás: ${recommended.season}. évad ${recommended.episode}. rész`
                        : recommendedSavedPos > 15
                        ? `Folytatás (${formatShortTime(recommendedSavedPos)})`
                        : 'Lejátszás'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenInlinePreview}
                    className={`flex min-h-[48px] items-center justify-center gap-2 rounded-xl border px-4 text-sm font-medium transition-colors ${
                      showInlinePreview
                        ? 'border-[var(--app-accent)] bg-[var(--app-accent)]/15 text-white'
                        : 'border-white/[0.12] bg-[var(--app-surface)] text-white hover:bg-[var(--app-surface-2)]'
                    }`}
                  >
                    <Eye className="h-4 w-4" />
                    <span>{showInlinePreview ? 'Előnézet elrejtése' : 'Előnézet'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      handleTriggerCast(
                        detail.type === 'series' ? recommended?.season : undefined,
                        detail.type === 'series' ? recommended?.episode : undefined
                      )
                    }
                    className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-white/[0.12] bg-[var(--app-surface)] px-4 text-sm font-medium text-white hover:bg-[var(--app-surface-2)]"
                  >
                    <Cast className="h-4 w-4" />
                    <span>
                      {recommendedSavedPos > 15
                        ? `Folytatás TV-n (${formatShortTime(recommendedSavedPos)})`
                        : 'Átküldés TV-re'}
                    </span>
                  </button>
                </div>

                {/* Inline Preview Box */}
                {showInlinePreview && (
                  <div className="overflow-hidden rounded-2xl border border-white/[0.1] bg-black">
                    {loadingPreview ? (
                      <div className="flex aspect-video items-center justify-center gap-2 text-xs text-[#9CA3AF]">
                        <Loader2 className="h-5 w-5 animate-spin text-[var(--app-accent)]" />
                        <span>Előnézet betöltése...</span>
                      </div>
                    ) : previewSource ? (
                      <div className="relative">
                        <video
                          src={previewSource.proxyUrl}
                          poster={previewVideo?.posterUrl || detail.posterUrl}
                          controls
                          autoPlay
                          muted
                          playsInline
                          className="aspect-video w-full object-contain"
                        />
                        <div className="flex items-center justify-between bg-[var(--app-surface)] px-3.5 py-2 text-xs text-[#9CA3AF]">
                          <span>Előnézet ({previewSource.quality}, némítva indítva)</span>
                          <button
                            type="button"
                            onClick={() =>
                              onPlay(
                                detail,
                                detail.type === 'series' ? recommended?.season : undefined,
                                detail.type === 'series' ? recommended?.episode : undefined,
                                false
                              )
                            }
                            className="font-semibold text-[var(--app-accent)] hover:underline"
                          >
                            Teljes képernyő
                          </button>
                        </div>
                      </div>
                    ) : isSafeHttpUrl(previewVideo?.embedUrl) ? (
                      <iframe
                        src={previewVideo.embedUrl}
                        title="Előnézet"
                        className="aspect-video w-full border-0"
                        allow="autoplay; encrypted-media; fullscreen"
                        allowFullScreen
                      />
                    ) : previewVideo?.trailerYoutubeId ? (
                      <iframe
                        src={`https://www.youtube.com/embed/${previewVideo.trailerYoutubeId}?autoplay=1&mute=1`}
                        title="Előzetes"
                        className="aspect-video w-full border-0"
                        allow="autoplay; encrypted-media"
                        allowFullScreen
                      />
                    ) : (
                      <div className="flex aspect-video items-center justify-center p-4 text-xs text-[#9CA3AF]">
                        Ehhez a műsorhoz nem érhető el közvetlen előnézet.
                      </div>
                    )}
                  </div>
                )}

                <p className="text-sm leading-relaxed text-[#D1D5DB]">{detail.description}</p>

                {(detail.director || detail.cast.length > 0) && (
                  <div className="space-y-1 pt-1 text-xs text-[#9CA3AF]">
                    {detail.director && (
                      <p>
                        <span className="text-white/70 font-medium">Rendező:</span> {detail.director}
                      </p>
                    )}
                    {detail.cast.length > 0 && (
                      <p className="line-clamp-2">
                        <span className="text-white/70 font-medium">Szereplők:</span>{' '}
                        {detail.cast.join(', ')}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Series Seasons & Episodes */}
            {detail.type === 'series' && detail.seasons.length > 0 && (
              <section className="space-y-4 border-t border-white/[0.08] pt-6">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-xl font-semibold text-white">
                    Évadok és részek
                  </h2>
                  {watchedSet.size > 0 && (
                    <span className="text-xs text-[#9CA3AF] tabular-nums">
                      {watchedSet.size} megnézett rész
                    </span>
                  )}
                </div>

                {/* Season tabs */}
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                  {detail.seasons.map((sNum) => {
                    const active = selectedSeason === sNum;
                    return (
                      <button
                        key={sNum}
                        type="button"
                        onClick={() => handleSeasonSelect(sNum)}
                        className={`min-h-[44px] rounded-xl px-4 text-sm font-semibold whitespace-nowrap shrink-0 tabular-nums transition-colors ${
                          active
                            ? 'bg-[var(--app-accent)] text-white'
                            : 'bg-[var(--app-surface)] text-[#9CA3AF] border border-white/[0.08] hover:text-white'
                        }`}
                      >
                        {sNum}. évad
                      </button>
                    );
                  })}
                </div>

                {/* Episodes list */}
                {loadingSeason ? (
                  <div className="flex items-center gap-2 py-8 text-sm text-[#9CA3AF]">
                    <Loader2 className="h-4 w-4 animate-spin text-[var(--app-accent)]" />
                    <span>{selectedSeason}. évad betöltése...</span>
                  </div>
                ) : (
                  <div className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.08] bg-[var(--app-surface)]">
                    {episodes.map((ep) => {
                      const isWatched = watchedSet.has(epKey(ep.season, ep.episode));
                      const epSavedPos = getSavedPositionForItem(progress, ep.season, ep.episode);
                      const isNext =
                        recommended?.season === ep.season && recommended?.episode === ep.episode;

                      return (
                        <div
                          key={`${ep.season}-${ep.episode}`}
                          className={`flex min-h-[60px] items-center justify-between gap-3 px-4 py-2.5 transition-colors ${
                            isNext ? 'bg-[var(--app-accent)]/[0.08]' : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onPlay(detail, ep.season, ep.episode, false)}
                            className="flex flex-1 min-w-0 items-center gap-3 text-left"
                          >
                            <div
                              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xs font-bold tabular-nums ${
                                isNext
                                  ? 'bg-[var(--app-accent)] text-white'
                                  : isWatched
                                  ? 'bg-emerald-500/15 text-emerald-400'
                                  : 'bg-white/[0.07] text-white'
                              }`}
                            >
                              {ep.episode}
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-white truncate">
                                {ep.season}. évad · {ep.title}
                              </p>
                              <p className="text-xs text-[#9CA3AF] tabular-nums">
                                {!isWatched && epSavedPos > 15
                                  ? `Megállítva: ${formatShortTime(epSavedPos)}`
                                  : isNext
                                  ? 'Következő a sorban'
                                  : isWatched
                                  ? 'Megnézve'
                                  : 'Koppints a lejátszáshoz'}
                              </p>
                            </div>
                          </button>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleTriggerCast(ep.season, ep.episode)}
                              aria-label={`${ep.title} átküldése TV-re`}
                              className="flex h-11 w-11 items-center justify-center rounded-xl text-[#D1D5DB] hover:bg-white/[0.08] hover:text-white"
                            >
                              <Cast className="h-4 w-4" />
                            </button>

                            <button
                              type="button"
                              onClick={() => onToggleEpisodeWatched(detail, ep.season, ep.episode)}
                              aria-label={
                                isWatched
                                  ? 'Megnézett jelölés levétele'
                                  : 'Megjelölés megnézettként'
                              }
                              className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                                isWatched
                                  ? 'text-emerald-400 hover:bg-emerald-500/15'
                                  : 'text-[#6B7280] hover:bg-white/[0.08] hover:text-white'
                              }`}
                            >
                              {isWatched ? (
                                <CheckCircle2 className="h-5 w-5" />
                              ) : (
                                <Check className="h-5 w-5" />
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Related */}
            {detail.related.length > 0 && (
              <section className="space-y-3 border-t border-white/[0.08] pt-6">
                <h2 className="font-display text-lg font-semibold text-white">Hasonló tartalmak</h2>
                <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6">
                  {detail.related.slice(0, 6).map((rel) => (
                    <button
                      key={rel.slug}
                      type="button"
                      onClick={() => onSelectRelated(rel)}
                      className="group flex flex-col text-left"
                    >
                      <div className="aspect-[2/3] w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[var(--app-surface)]">
                        <img
                          src={rel.posterUrl}
                          alt={rel.title}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover transition-transform group-hover:scale-105"
                        />
                      </div>
                      <span className="mt-1.5 line-clamp-1 text-xs font-medium text-[#D1D5DB] group-hover:text-white">
                        {rel.title}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

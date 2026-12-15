import { useEffect, useRef, useState } from 'react';
import {
  Cast,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Maximize2,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Settings2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type HlsType from 'hls.js';
import { resolveVideoStream } from '../services/api';
import {
  loadAutoPlayNext,
  loadPreferredQuality,
  savePreferredQuality,
} from '../services/storage';
import type { EpisodeItem, MediaDetail, ResolvedVideo, VideoSource } from '../types';

interface VideoPlayerModalProps {
  open: boolean;
  detail: MediaDetail;
  season?: number;
  episode?: number;
  initialPosition?: number;
  isPreviewMode?: boolean;
  nextEpisode?: EpisodeItem | null;
  onClose: () => void;
  onProgressUpdate: (positionSeconds: number, durationSeconds: number) => void;
  onMarkWatched: (season?: number, episode?: number) => void;
  onPlayNextEpisode: () => void;
  onOpenCast: (resolved: ResolvedVideo | null, positionSeconds: number) => void;
}

function isSafeHttpUrl(raw?: string): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function VideoPlayerModal({
  open,
  detail,
  season,
  episode,
  initialPosition = 0,
  isPreviewMode = false,
  nextEpisode,
  onClose,
  onProgressUpdate,
  onMarkWatched,
  onPlayNextEpisode,
  onOpenCast,
}: VideoPlayerModalProps) {
  const [resolved, setResolved] = useState<ResolvedVideo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [quality, setQuality] = useState<string>(() => loadPreferredQuality());
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [mirrorSelection, setMirrorSelection] = useState<{ epKey: string; url: string } | null>(
    null
  );
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [markedDone, setMarkedDone] = useState(false);
  const currentEpisodeKey = `${detail.slug}:${season ?? 0}:${episode ?? 0}`;
  const selectedMirrorUrl =
    mirrorSelection?.epKey === currentEpisodeKey ? mirrorSelection.url : undefined;

  // Player control bar state
  const [isPlaying, setIsPlaying] = useState(true);
  const [currentTime, setCurrentTime] = useState(initialPosition);
  const [dragTime, setDragTime] = useState<number | null>(null);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(isPreviewMode);
  const [fallbackDirectUrl, setFallbackDirectUrl] = useState(false);
  const [forceHlsJs, setForceHlsJs] = useState(false);
  const [failedSourceUrls, setFailedSourceUrls] = useState<string[]>([]);
  const [allSourcesFailed, setAllSourcesFailed] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<HlsType | null>(null);
  const savedTimeRef = useRef<number>(initialPosition);
  const latestProgressRef = useRef<{ pos: number; dur: number }>({ pos: 0, dur: 0 });
  const onProgressUpdateRef = useRef(onProgressUpdate);
  onProgressUpdateRef.current = onProgressUpdate;
  const onPlayNextEpisodeRef = useRef(onPlayNextEpisode);
  onPlayNextEpisodeRef.current = onPlayNextEpisode;

  useEffect(() => {
    if (!open || isPreviewMode) return;
    return () => {
      if (latestProgressRef.current.pos > 0) {
        onProgressUpdateRef.current(latestProgressRef.current.pos, latestProgressRef.current.dur);
      }
    };
  }, [open, isPreviewMode]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError(null);
    setResolved(null);
    setAutoNextCountdown(null);
    setMarkedDone(false);
    setMuted(isPreviewMode);
    setFallbackDirectUrl(false);
    setForceHlsJs(false);
    setFailedSourceUrls([]);
    setAllSourcesFailed(false);
    setDragTime(null);
    savedTimeRef.current = isPreviewMode ? 0 : initialPosition;
    setCurrentTime(isPreviewMode ? 0 : initialPosition);

    let cancelled = false;
    const epUrl =
      season && episode
        ? detail.episodesBySeason[season]?.find((x) => x.episode === episode)?.url
        : undefined;
    (async () => {
      try {
        const data = await resolveVideoStream({
          slug: detail.slug,
          season,
          episode,
          episodeUrl: epUrl,
          embedUrl: selectedMirrorUrl,
          source: detail.source,
        });
        if (cancelled) return;
        setResolved(data);
        if (data.durationSeconds) setDuration(data.durationSeconds);
        if (data.sources.length > 0) {
          const pref = data.sources.find((s) => s.quality === quality);
          if (!pref) {
            const mp4OrHls = data.sources.find((s) => !s.mimeType.includes('webm'));
            setQuality((mp4OrHls && data.sources[0].mimeType.includes('webm') && typeof document !== 'undefined' && !document.createElement('video').canPlayType('video/webm')) ? mp4OrHls.quality : data.sources[0].quality);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError((err as Error).message || 'Nem sikerült betölteni a videót.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, detail.slug, detail.source, season, episode, selectedMirrorUrl, isPreviewMode]);

  useEffect(() => {
    if (autoNextCountdown === null) return;
    if (autoNextCountdown <= 0) {
      setAutoNextCountdown(null);
      onPlayNextEpisodeRef.current();
      return;
    }
    const t = window.setTimeout(
      () => setAutoNextCountdown((c) => (c !== null ? c - 1 : null)),
      1000
    );
    return () => window.clearTimeout(t);
  }, [autoNextCountdown]);

  const displayTitle =
    season && episode ? `${detail.title} — ${season}. évad ${episode}. rész` : detail.title;

  // Media Session API for lock-screen / background playback controls on Android phone
  useEffect(() => {
    if (!open || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: displayTitle,
        artist: detail.source === 'sorozatok' ? 'Sorozatok' : 'JobbMintATv',
        artwork: detail.posterUrl ? [{ src: detail.posterUrl }] : [],
      });
      navigator.mediaSession.setActionHandler('play', () => {
        videoRef.current?.play().catch(() => {});
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        videoRef.current?.pause();
      });
      navigator.mediaSession.setActionHandler('seekbackward', () => {
        if (videoRef.current) videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 15);
      });
      navigator.mediaSession.setActionHandler('seekforward', () => {
        if (videoRef.current) videoRef.current.currentTime += 15;
      });
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (videoRef.current && typeof details.seekTime === 'number') {
          videoRef.current.currentTime = details.seekTime;
        }
      });
    } catch {
      // ignore
    }
  }, [open, displayTitle, detail.posterUrl]);

  const sources = resolved?.sources || [];
  const playableSources = sources.filter((s) => !failedSourceUrls.includes(s.url));
  const activeSource: VideoSource | undefined = !allSourcesFailed
    ? playableSources.find((s) => s.quality === quality) || playableSources[0]
    : undefined;
  const videoSrcUrl = activeSource
    ? fallbackDirectUrl
      ? activeSource.url
      : activeSource.proxyUrl
    : undefined;
  const isHlsSource = Boolean(
    activeSource &&
      (activeSource.mimeType.toLowerCase().includes('mpegurl') ||
        videoSrcUrl?.toLowerCase().includes('.m3u8'))
  );

  useEffect(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    const vid = videoRef.current;
    if (!open || !vid || !videoSrcUrl || !isHlsSource) return;

    const nativeSupport = Boolean(vid.canPlayType('application/vnd.apple.mpegurl'));
    if (nativeSupport && !forceHlsJs) {
      vid.src = videoSrcUrl;
      return () => {
        vid.removeAttribute('src');
      };
    }

    let disposed = false;
    import('hls.js')
      .then(({ default: Hls }) => {
        if (disposed || !vid) return;
        if (Hls.isSupported()) {
          const hls = new Hls({ enableWorker: true, lowLatencyMode: false });
          hlsRef.current = hls;
          hls.loadSource(videoSrcUrl);
          hls.attachMedia(vid);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (savedTimeRef.current > 5 && !isPreviewMode) {
              vid.currentTime = savedTimeRef.current;
            }
            vid.play().catch(() => {});
          });
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (data.fatal && activeSource) {
              hls.destroy();
              hlsRef.current = null;
              if (!fallbackDirectUrl && activeSource.proxyUrl !== activeSource.url) {
                setFallbackDirectUrl(true);
              } else {
                const nextFailed = [...failedSourceUrls, activeSource.url];
                setFailedSourceUrls(nextFailed);
                setFallbackDirectUrl(false);
                setForceHlsJs(false);
                const nextAvail = sources.find((s) => !nextFailed.includes(s.url));
                if (nextAvail) setQuality(nextAvail.quality);
                else setAllSourcesFailed(true);
              }
            }
          });
        } else {
          vid.src = videoSrcUrl;
        }
      })
      .catch(() => {
        if (!disposed && vid) {
          vid.src = videoSrcUrl;
        }
      });

    return () => {
      disposed = true;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      vid.removeAttribute('src');
    };
  }, [open, videoSrcUrl, isHlsSource, forceHlsJs, isPreviewMode]);

  if (!open) return null;

  const handleQualitySwitch = (newQ: string) => {
    if (videoRef.current) {
      savedTimeRef.current = videoRef.current.currentTime;
    }
    setFallbackDirectUrl(false);
    setForceHlsJs(false);
    setAllSourcesFailed(false);
    setFailedSourceUrls((prev) => prev.filter((u) => sources.find((s) => s.quality === newQ)?.url !== u));
    setQuality(newQ);
    savePreferredQuality(newQ);
    setShowQualityMenu(false);
  };

  const togglePlayPause = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  };

  const seekBy = (delta: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    const max = vid.duration || duration || Number.MAX_SAFE_INTEGER;
    const next = Math.max(0, Math.min(max, vid.currentTime + delta));
    vid.currentTime = next;
    setCurrentTime(Math.floor(next));
  };

  const seekTo = (sec: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.currentTime = sec;
    setCurrentTime(Math.floor(sec));
  };

  const handleVolumeChange = (nextVol: number) => {
    const clamped = Math.max(0, Math.min(1, nextVol));
    setVolume(clamped);
    setMuted(clamped === 0);
    if (videoRef.current) {
      videoRef.current.volume = clamped;
      videoRef.current.muted = clamped === 0;
    }
  };

  const toggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    if (videoRef.current) {
      videoRef.current.muted = nextMuted;
    }
  };

  const handlePiP = async () => {
    const vid = videoRef.current;
    if (!vid || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await vid.requestPictureInPicture();
      }
    } catch {
      // ignore
    }
  };

  const handleFullscreen = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.requestFullscreen) {
      vid.requestFullscreen().catch(() => {});
    }
  };

  const handleTimeUpdate = () => {
    const vid = videoRef.current;
    if (!vid) return;
    const cur = Math.floor(vid.currentTime);
    const dur = Math.floor(vid.duration || resolved?.durationSeconds || 0);
    latestProgressRef.current = { pos: cur, dur };
    setCurrentTime(cur);
    if (dur > 0) setDuration(dur);

    if (isPreviewMode) return;
    if (cur > 0 && cur % 4 === 0) {
      onProgressUpdate(cur, dur);
    }
    if (!markedDone && dur > 30 && cur / dur >= 0.85) {
      setMarkedDone(true);
      onMarkWatched(season, episode);
    }
  };

  const handleEnded = () => {
    setIsPlaying(false);
    if (isPreviewMode) return;
    const dur = Math.floor(videoRef.current?.duration || resolved?.durationSeconds || 0);
    onProgressUpdate(dur, dur);
    onMarkWatched(season, episode);
    setMarkedDone(true);
    if (nextEpisode && loadAutoPlayNext()) {
      setAutoNextCountdown(5);
    }
  };

  const volPercent = Math.round((muted ? 0 : volume) * 100);
  const displayedTime = dragTime ?? currentTime;

  const commitSeek = (targetSeconds: number) => {
    setDragTime(null);
    seekTo(targetSeconds);
  };

  const handleVideoElementError = () => {
    if (!activeSource) return;
    if (isHlsSource && !forceHlsJs) {
      setForceHlsJs(true);
      return;
    }
    if (!fallbackDirectUrl && activeSource.proxyUrl !== activeSource.url) {
      setFallbackDirectUrl(true);
      return;
    }
    const nextFailed = [...failedSourceUrls, activeSource.url];
    setFailedSourceUrls(nextFailed);
    setFallbackDirectUrl(false);
    setForceHlsJs(false);
    const nextAvail = sources.find((s) => !nextFailed.includes(s.url));
    if (nextAvail) {
      setQuality(nextAvail.quality);
    } else {
      setAllSourcesFailed(true);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      <header className="flex h-14 items-center justify-between gap-3 border-b border-white/[0.08] bg-[var(--app-bg)]/95 px-4 pt-safe">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">
            {isPreviewMode ? `Előnézet: ${displayTitle}` : displayTitle}
          </p>
          {resolved && activeSource && (
            <p className="text-[11px] text-[#9CA3AF] tabular-nums">
              Közvetlen {resolved.provider === 'videa' ? 'Videa' : resolved.provider === 'indavideo' ? 'Indavideo' : resolved.provider === 'okru' ? 'OK.ru' : 'videó'} lejátszás · {activeSource.quality}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {sources.length > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowQualityMenu((v) => !v)}
                className="flex h-11 items-center gap-1.5 rounded-xl bg-white/[0.08] px-3 text-xs font-medium text-white hover:bg-white/[0.15]"
              >
                <Settings2 className="h-4 w-4" />
                <span className="tabular-nums">{activeSource?.quality || quality}</span>
              </button>

              {showQualityMenu && (
                <div className="absolute right-0 top-12 z-20 w-40 rounded-xl border border-white/[0.12] bg-[var(--app-surface)] p-1.5 shadow-2xl">
                  {sources.map((src, idx) => (
                    <button
                      key={`${src.quality}-${idx}`}
                      type="button"
                      onClick={() => handleQualitySwitch(src.quality)}
                      className={`flex min-h-[40px] w-full items-center justify-between rounded-lg px-3 text-xs font-medium ${
                        activeSource?.url === src.url
                          ? 'bg-[var(--app-accent)] text-white'
                          : 'text-[#D1D5DB] hover:bg-white/[0.08]'
                      }`}
                    >
                      <span>{src.quality}</span>
                      <span className="text-[10px] opacity-75">
                        {src.mimeType.includes('webm')
                          ? 'WebM'
                          : src.mimeType.toLowerCase().includes('mpegurl') || src.url.includes('.m3u8')
                          ? 'HLS'
                          : 'MP4'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() =>
              onOpenCast(resolved, Math.floor(videoRef.current?.currentTime || savedTimeRef.current || 0))
            }
            aria-label="Átküldés TV-re"
            className="flex h-11 items-center gap-1.5 rounded-xl bg-[var(--app-accent)] px-3 text-xs font-semibold text-white hover:bg-[var(--app-accent-hover)]"
          >
            <Cast className="h-4 w-4" />
            <span className="hidden sm:inline">TV Cast</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (videoRef.current && !isPreviewMode) {
                const dur = Math.floor(videoRef.current.duration || resolved?.durationSeconds || 0);
                onProgressUpdate(Math.floor(videoRef.current.currentTime), dur);
              }
              onClose();
            }}
            aria-label="Lejátszó bezárása"
            className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </header>

      <div className="relative flex flex-1 items-center justify-center bg-black overflow-hidden">
        {loading ? (
          <div className="flex flex-col items-center gap-3 text-sm text-[#9CA3AF]">
            <Loader2 className="h-8 w-8 animate-spin text-[var(--app-accent)]" />
            <span>Videóforrás feloldása...</span>
          </div>
        ) : error ? (
          <div className="max-w-md px-6 text-center space-y-3">
            <p className="text-sm text-rose-400">{error}</p>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl bg-white/[0.1] px-5 text-sm font-medium text-white"
            >
              Vissza
            </button>
          </div>
        ) : activeSource && videoSrcUrl ? (
          <video
            key={`${activeSource.url}-${fallbackDirectUrl ? 'direct' : 'proxy'}-${forceHlsJs ? 'hlsjs' : 'native'}`}
            ref={videoRef}
            src={isHlsSource ? undefined : videoSrcUrl}
            poster={resolved?.posterUrl || detail.posterUrl}
            autoPlay
            playsInline
            muted={muted}
            preload="metadata"
            onClick={togglePlayPause}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onError={handleVideoElementError}
            onLoadedMetadata={() => {
              if (videoRef.current) {
                videoRef.current.volume = volume;
                if (savedTimeRef.current > 5 && !isPreviewMode) {
                  videoRef.current.currentTime = savedTimeRef.current;
                }
                if (videoRef.current.duration && Number.isFinite(videoRef.current.duration)) {
                  setDuration(Math.floor(videoRef.current.duration));
                }
                videoRef.current.play().catch(() => {});
              }
            }}
            onTimeUpdate={handleTimeUpdate}
            onEnded={handleEnded}
            className="h-full w-full max-h-full object-contain cursor-pointer"
          />
        ) : isSafeHttpUrl(resolved?.embedUrl) ? (
          <iframe
            src={
              resolved.embedUrl.includes('youtube') && !resolved.embedUrl.includes('autoplay=')
                ? `${resolved.embedUrl}${resolved.embedUrl.includes('?') ? '&' : '?'}autoplay=1${isPreviewMode ? '&mute=1' : ''}&rel=0`
                : resolved.embedUrl
            }
            title={isPreviewMode ? `Előnézet: ${displayTitle}` : displayTitle}
            className="h-full w-full border-0"
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
          />
        ) : resolved?.trailerYoutubeId ? (
          <iframe
            src={`https://www.youtube.com/embed/${resolved.trailerYoutubeId}?autoplay=1${isPreviewMode ? '&mute=1' : ''}&rel=0`}
            title={isPreviewMode ? `Előnézet: ${displayTitle}` : displayTitle}
            className="h-full w-full border-0"
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
          />
        ) : (
          <p className="text-sm text-[#9CA3AF]">Ehhez a tételhez nem található lejátszható forrás.</p>
        )}

        {autoNextCountdown !== null && nextEpisode && (
          <div className="absolute bottom-6 right-4 left-4 sm:left-auto sm:w-80 rounded-2xl border border-white/[0.15] bg-[var(--app-surface)]/95 p-4 backdrop-blur-md">
            <div className="flex items-center gap-2 text-xs text-emerald-400 font-medium">
              <CheckCircle2 className="h-4 w-4" />
              <span>Rész megnézve</span>
            </div>
            <p className="mt-1 text-sm font-semibold text-white">
              Következő: {nextEpisode.season}. évad {nextEpisode.episode}. rész
            </p>
            <p className="mt-0.5 text-xs text-[#9CA3AF] tabular-nums">
              Automatikus indítás {autoNextCountdown} mp múlva...
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setAutoNextCountdown(null);
                  onPlayNextEpisode();
                }}
                className="flex flex-1 min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[var(--app-accent)] text-xs font-semibold text-white"
              >
                <span>Indítás most</span>
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setAutoNextCountdown(null)}
                className="min-h-[44px] rounded-xl bg-white/[0.1] px-4 text-xs font-medium text-white hover:bg-white/[0.18]"
              >
                Leállítás
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom player control bar: seek, play/pause, volume, PiP, fullscreen */}
      {activeSource && (
        <div className="border-t border-white/[0.08] bg-[var(--app-bg)]/95 px-4 py-3 pb-safe space-y-2.5">
          <div className="mx-auto max-w-5xl space-y-2.5">
            <div className="flex items-center gap-2.5 text-xs text-[#9CA3AF] tabular-nums">
              <span className="w-12 text-right shrink-0">{formatTime(displayedTime)}</span>
              <input
                type="range"
                aria-label="Tekerés a videóban"
                min={0}
                max={duration || 100}
                value={displayedTime}
                onPointerDown={() => setDragTime(currentTime)}
                onChange={(e) => setDragTime(Number(e.target.value))}
                onPointerUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
                onTouchEnd={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
                onKeyUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
                className="h-1.5 flex-1 cursor-pointer accent-[var(--app-accent)]"
              />
              <span className="w-12 shrink-0">{formatTime(duration)}</span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => seekBy(-15)}
                  aria-label="15 másodperc vissza"
                  className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  onClick={togglePlayPause}
                  aria-label={isPlaying ? 'Szünet' : 'Folytatás'}
                  className="flex h-11 items-center gap-2 rounded-xl bg-[var(--app-accent)] px-4 text-xs font-semibold text-white hover:bg-[var(--app-accent-hover)]"
                >
                  {isPlaying ? (
                    <>
                      <Pause className="h-4 w-4" />
                      <span>Szünet</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4 fill-current" />
                      <span>Folytatás</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => seekBy(15)}
                  aria-label="15 másodperc előre"
                  className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
                >
                  <RotateCw className="h-4 w-4" />
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={muted ? 'Hang bekapcsolása' : 'Némítás'}
                  className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
                >
                  {muted || volPercent === 0 ? (
                    <VolumeX className="h-4 w-4 text-rose-400" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </button>
                <input
                  type="range"
                  aria-label="Hangerő"
                  min={0}
                  max={100}
                  value={volPercent}
                  onChange={(e) => handleVolumeChange(Number(e.target.value) / 100)}
                  className="w-20 sm:w-28 h-1.5 cursor-pointer accent-[var(--app-accent)]"
                />

                {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
                  <button
                    type="button"
                    onClick={handlePiP}
                    aria-label="Kép a képben"
                    className="hidden sm:flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
                  >
                    <PictureInPicture2 className="h-4 w-4" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleFullscreen}
                  aria-label="Teljes képernyő"
                  className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
                >
                  <Maximize2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {resolved && (resolved.mirrors.length > 1 || (!activeSource && nextEpisode && !isPreviewMode)) && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar border-t border-white/[0.08] bg-[var(--app-bg)] px-4 py-2 pb-safe">
          {resolved.mirrors.length > 1 && (
            <>
              <span className="text-xs text-[#9CA3AF] whitespace-nowrap shrink-0">Források:</span>
              {resolved.mirrors.map((m, idx) => (
                <button
                  key={`${m.url}-${idx}`}
                  type="button"
                  onClick={() => setMirrorSelection({ epKey: currentEpisodeKey, url: m.url })}
                  className={`min-h-[36px] rounded-lg px-3 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    selectedMirrorUrl === m.url || (!selectedMirrorUrl && idx === 0)
                      ? 'bg-[var(--app-accent)] text-white'
                      : 'bg-[var(--app-surface-2)] text-[#D1D5DB] hover:bg-white/[0.1]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </>
          )}
          {!activeSource && !isPreviewMode && detail.type === 'series' && (
            <button
              type="button"
              onClick={() => {
                onMarkWatched(season, episode);
                setMarkedDone(true);
              }}
              className={`flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 text-xs font-medium whitespace-nowrap shrink-0 ${
                markedDone
                  ? 'bg-emerald-500/20 text-emerald-400'
                  : 'bg-white/[0.08] text-[#D1D5DB] hover:bg-white/[0.15]'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{markedDone ? 'Megnézve' : 'Megnézettnek jelölés'}</span>
            </button>
          )}
          {nextEpisode && !isPreviewMode && (
            <button
              type="button"
              onClick={() => {
                if (!activeSource) onMarkWatched(season, episode);
                onPlayNextEpisode();
              }}
              className="ml-auto flex min-h-[36px] items-center gap-1 rounded-lg bg-white/[0.1] px-3 text-xs font-medium text-white whitespace-nowrap shrink-0 hover:bg-white/[0.18]"
            >
              <span>Következő rész</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

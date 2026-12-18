import { useEffect, useState } from 'react';
import {
  Cast,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Square,
  Tv,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { castManager, type CastMediaContext } from '../services/castManager';
import { loadPreferredQuality, savePreferredQuality } from '../services/storage';
import type { CastSessionState, LanCastDevice, ResolvedVideo, VideoSource } from '../types';

interface CastDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  posterUrl?: string;
  resolvedVideo: ResolvedVideo | null;
  resolving: boolean;
  startPosition?: number;
  mediaContext?: CastMediaContext;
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

function pickDefaultTvSource(sources: VideoSource[], preferredQuality: string): VideoSource | undefined {
  if (!sources.length) return undefined;
  const preferredMp4 = sources.find(
    (s) => s.quality === preferredQuality && s.mimeType.includes('mp4')
  );
  if (preferredMp4) return preferredMp4;
  // Most Chromecasts / Android TV Cast receivers decode H.264 MP4 most reliably (VP9 WebM can play audio-only,
  // and HLS requires strict CORS/segment timing), so default to MP4 when available.
  const bestMp4 = sources.find((s) => s.mimeType.includes('mp4'));
  return bestMp4 || sources.find((s) => !s.mimeType.includes('webm')) || sources[0];
}

function toAbsoluteStreamUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl, window.location.origin).href;
  } catch {
    return rawUrl;
  }
}

export function CastDialog({
  open,
  onClose,
  title,
  subtitle,
  posterUrl,
  resolvedVideo,
  resolving,
  startPosition = 0,
  mediaContext,
}: CastDialogProps) {
  const [castState, setCastState] = useState<CastSessionState>(() => castManager.getState());
  const [selectedQuality, setSelectedQuality] = useState<string>(() => loadPreferredQuality());
  const [dragTime, setDragTime] = useState<number | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [ytCastFailed, setYtCastFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [startFromZero, setStartFromZero] = useState(false);
  const [manualIp, setManualIp] = useState('');
  const [probingIp, setProbingIp] = useState(false);

  useEffect(() => castManager.subscribe(setCastState), []);

  useEffect(() => {
    setYtCastFailed(false);
    setStatusMsg(null);
    setStartFromZero(false);
  }, [open, resolvedVideo?.embedUrl, resolvedVideo?.trailerYoutubeId, startPosition]);

  useEffect(() => {
    if (open && !castManager.isNativeAndroid()) {
      void castManager.refreshLanDevices(false);
    }
  }, [open]);

  useEffect(() => {
    if (!resolvedVideo?.sources.length) return;
    const picked = pickDefaultTvSource(resolvedVideo.sources, loadPreferredQuality());
    if (picked) {
      setSelectedQuality(picked.quality);
    }
  }, [resolvedVideo]);

  if (!open) return null;

  const sources = resolvedVideo?.sources || [];
  const activeSource: VideoSource | undefined =
    sources.find((s) => s.quality === selectedQuality) ||
    pickDefaultTvSource(sources, selectedQuality);
  const volPercent = Math.round((castState.muted ? 0 : castState.volume) * 100);
  const displayedTime = dragTime ?? castState.currentTime;
  const effectiveStartPosition = startFromZero ? 0 : Math.max(0, Math.floor(startPosition));

  const handleQualitySelect = (q: string) => {
    setSelectedQuality(q);
    savePreferredQuality(q);
  };

  const handleCastNow = async (forcePicker = false) => {
    if (!activeSource) return;
    setStatusMsg(null);
    const res = await castManager.castSource({
      source: activeSource,
      title,
      subtitle,
      posterUrl: posterUrl || resolvedVideo?.posterUrl,
      startPosition: effectiveStartPosition,
      durationSeconds: resolvedVideo?.durationSeconds,
      forcePicker,
      mediaContext: {
        ...mediaContext,
        allSources: sources,
      },
    });
    setStatusMsg(res.message);
  };

  const handleCastToLanDevice = async (device: LanCastDevice) => {
    if (!activeSource) return;
    setStatusMsg(`Csatlakozás és indítás: ${device.name}...`);
    const res = await castManager.castToLanDevice({
      device,
      source: activeSource,
      title,
      subtitle,
      posterUrl: posterUrl || resolvedVideo?.posterUrl,
      startPosition: effectiveStartPosition,
      durationSeconds: resolvedVideo?.durationSeconds,
      mediaContext: {
        ...mediaContext,
        allSources: sources,
      },
    });
    setStatusMsg(res.message);
  };

  const handleAddManualIp = async () => {
    if (!manualIp.trim()) return;
    setProbingIp(true);
    const res = await castManager.addLanDeviceByIp(manualIp);
    setProbingIp(false);
    setStatusMsg(res.message);
    if (res.ok) {
      setManualIp('');
    }
  };

  const handleCopyUrl = async (overrideUrl?: string) => {
    const target = overrideUrl || activeSource?.url;
    if (!target) return;
    try {
      await navigator.clipboard.writeText(toAbsoluteStreamUrl(target));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setStatusMsg('A link másolása nem engedélyezett.');
    }
  };

  const commitSeek = (targetSeconds: number) => {
    setDragTime(null);
    castManager.seekTo(targetSeconds);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-t-3xl sm:rounded-2xl border border-white/[0.1] bg-[var(--app-surface)] p-5 max-h-[88vh] overflow-y-auto pb-safe"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/20 sm:hidden" />

        <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3.5">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold text-white flex items-center gap-2">
              <Cast className="h-5 w-5 text-[var(--app-accent)] shrink-0" />
              <span>Átküldés TV-re</span>
            </h2>
            {title && (
              <p className="mt-0.5 truncate text-xs text-[#9CA3AF]">
                {title} {subtitle ? `· ${subtitle}` : ''}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Bezárás"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#9CA3AF] hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-5">
          {castState.pendingAutoNext && (
            <div className="rounded-xl border border-[var(--app-accent)]/35 bg-[var(--app-surface-2)] p-4 space-y-3">
              <div>
                <p className="text-sm font-semibold text-white">
                  Következő rész: {castState.pendingAutoNext.subtitle}
                </p>
                <p className="mt-0.5 text-xs text-[#9CA3AF] tabular-nums">
                  Automatikus átküldés a TV-re {castState.pendingAutoNext.countdownSeconds} mp múlva...
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => castManager.playNextCastNow()}
                  className="flex flex-1 min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[var(--app-accent)] text-xs font-semibold text-white hover:bg-[var(--app-accent-hover)]"
                >
                  <span>Indítás most</span>
                  <ChevronRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => castManager.cancelAutoNext()}
                  className="min-h-[44px] rounded-xl bg-white/[0.1] px-4 text-xs font-medium text-white hover:bg-white/[0.18]"
                >
                  Leállítás
                </button>
              </div>
            </div>
          )}

          {castState.connected && (
            <div className="rounded-xl border border-white/[0.1] bg-[var(--app-surface-2)] p-4 space-y-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Tv className="h-5 w-5 text-[var(--app-accent)] shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white truncate">
                      {castState.deviceName}
                    </p>
                    <p className="text-xs text-[#9CA3AF] truncate">
                      {castState.mediaTitle || 'Csatlakoztatva'} · {castState.quality}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => castManager.stopCast()}
                  className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-white/[0.08] px-3 text-xs font-medium text-white hover:bg-white/[0.15]"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>Leállítás</span>
                </button>
              </div>

              {castState.duration > 0 && (
                <div className="space-y-1.5">
                  <input
                    type="range"
                    aria-label="Tekerés a TV-n"
                    min={0}
                    max={castState.duration}
                    value={displayedTime}
                    onPointerDown={() => setDragTime(castState.currentTime)}
                    onChange={(e) => setDragTime(Number(e.target.value))}
                    onPointerUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
                    onTouchEnd={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
                    onKeyUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
                    className="w-full accent-[var(--app-accent)]"
                  />
                  <div className="flex justify-between text-xs text-[#9CA3AF] tabular-nums">
                    <span>{formatTime(displayedTime)}</span>
                    <span>{formatTime(castState.duration)}</span>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => castManager.seekTo(castState.currentTime - 15)}
                    aria-label="15 másodperc vissza"
                    className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
                  >
                    <RotateCcw className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => castManager.togglePlayPause()}
                    aria-label={castState.playerState === 'PLAYING' ? 'Szünet' : 'Folytatás'}
                    className="flex h-11 w-14 items-center justify-center rounded-xl bg-[var(--app-accent)] text-white hover:bg-[var(--app-accent-hover)]"
                  >
                    {castState.playerState === 'PLAYING' ? (
                      <Pause className="h-5 w-5" />
                    ) : (
                      <Play className="h-5 w-5 fill-current" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => castManager.seekTo(castState.currentTime + 15)}
                    aria-label="15 másodperc előre"
                    className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
                  >
                    <RotateCw className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => castManager.toggleMute()}
                    aria-label={castState.muted ? 'Hang be' : 'Némítás'}
                    className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-white hover:bg-white/[0.15]"
                  >
                    {castState.muted || volPercent === 0 ? (
                      <VolumeX className="h-4 w-4 text-rose-400" />
                    ) : (
                      <Volume2 className="h-4 w-4" />
                    )}
                  </button>
                  <input
                    type="range"
                    aria-label="TV hangerő"
                    min={0}
                    max={100}
                    value={volPercent}
                    onChange={(e) => castManager.setVolume(Number(e.target.value) / 100)}
                    className="w-24 h-1.5 accent-[var(--app-accent)]"
                  />
                </div>
              </div>
            </div>
          )}

          {resolving ? (
            <div className="flex items-center justify-center gap-2.5 py-8 text-sm text-[#9CA3AF]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--app-accent)]" />
              <span>Közvetlen videófolyam feloldása (Videa / szerver)...</span>
            </div>
          ) : sources.length > 0 ? (
            <>
              <div>
                <div className="mb-2 flex items-center justify-between text-xs text-[#9CA3AF]">
                  <span className="font-medium text-white">Átküldési minőség kiválasztása</span>
                  <span>Közvetlen TV-stream (telefon kikapcsolható)</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {sources.map((src, idx) => {
                    const active = activeSource?.url === src.url;
                    const isWebm = src.mimeType.includes('webm');
                    const isHls = src.mimeType.toLowerCase().includes('mpegurl') || src.url.toLowerCase().includes('.m3u8');
                    const codecLabel = isWebm
                      ? 'WebM (VP9)'
                      : isHls
                        ? 'HLS (TV-kompatibilis)'
                        : 'MP4 (TV-ajánlott)';
                    return (
                      <button
                        key={`${src.quality}-${idx}`}
                        type="button"
                        onClick={() => handleQualitySelect(src.quality)}
                        className={`flex min-h-[52px] flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition-colors ${
                          active
                            ? 'border-[var(--app-accent)] bg-[var(--app-accent)]/15 text-white'
                            : 'border-white/[0.08] bg-[var(--app-surface-2)] text-[#D1D5DB] hover:bg-white/[0.08]'
                        }`}
                      >
                        <span className="text-sm font-semibold tabular-nums">
                          {src.quality} {src.isHd && !src.quality.includes('HD') ? 'HD' : ''}
                        </span>
                        <span className={`text-[11px] ${isWebm ? 'text-amber-300/90' : 'text-emerald-400/90'}`}>
                          {codecLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {activeSource?.mimeType.includes('webm') && (
                  <p className="mt-2 text-[11px] text-amber-300/90">
                    Figyelem: egyes régebbi Chromecast / TV eszközök a WebM (VP9) formátumnál csak hangot játszanak kép nélkül. Ha nincs kép, válassz MP4 minőséget!
                  </p>
                )}
              </div>

              {startPosition > 15 && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[var(--app-surface-2)] px-3.5 py-2.5 text-xs">
                  <span className="text-[#D1D5DB] tabular-nums">
                    {startFromZero
                      ? 'Indítás elölről (0:00)'
                      : `Mentett pozíció: ${formatTime(startPosition)}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setStartFromZero((v) => !v)}
                    className="font-semibold text-[var(--app-accent)] hover:underline shrink-0"
                  >
                    {startFromZero ? `Folytatás (${formatTime(startPosition)})` : 'Indítás elölről'}
                  </button>
                </div>
              )}

              <div className="space-y-2.5">
                {castState.lanCastAvailable && !castManager.isNativeAndroid() && activeSource ? (
                  <div className="space-y-3">
                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-100">
                      <strong>Otthoni Cast-híd aktív</strong> — válassz TV-t, és a film a háttérben elindul (a telefont ki is kapcsolhatod).
                    </div>

                    <div className="flex items-center justify-between text-xs text-[#9CA3AF]">
                      <span className="font-medium text-white">Elérhető Chromecast / TV eszközök</span>
                      <button
                        type="button"
                        onClick={() => castManager.refreshLanDevices(true)}
                        disabled={castState.lanScanning}
                        className="inline-flex items-center gap-1 font-medium text-[var(--app-accent)] hover:underline disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${castState.lanScanning ? 'animate-spin' : ''}`} />
                        <span>Frissítés</span>
                      </button>
                    </div>

                    {(castState.lanDevices || []).length > 0 ? (
                      <div className="space-y-2">
                        {(castState.lanDevices || []).map((dev) => (
                          <button
                            key={`${dev.host}:${dev.port}`}
                            type="button"
                            disabled={castState.connecting}
                            onClick={() => handleCastToLanDevice(dev)}
                            className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border border-white/[0.1] bg-[var(--app-surface-2)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--app-accent)] hover:bg-[var(--app-accent)]/15 disabled:opacity-60"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Tv className="h-5 w-5 text-[var(--app-accent)] shrink-0" />
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-white">{dev.name}</p>
                                <p className="truncate text-[11px] text-[#9CA3AF] tabular-nums">
                                  {dev.host}{dev.model ? ` · ${dev.model}` : ''}
                                </p>
                              </div>
                            </div>
                            {castState.connecting ? (
                              <Loader2 className="h-4 w-4 animate-spin text-[var(--app-accent)] shrink-0" />
                            ) : (
                              <span className="shrink-0 rounded-lg bg-[var(--app-accent)] px-2.5 py-1 text-xs font-semibold text-white">
                                Küldés
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="rounded-xl border border-white/[0.08] bg-[var(--app-bg)] px-3.5 py-2.5 text-xs text-[#9CA3AF]">
                        {castState.lanScanning
                          ? 'Chromecast eszközök keresése a helyi Wi-Fi-n...'
                          : 'Nem találtam automatikusan TV-t. Add meg lent a Chromecast helyi IP-címét (pl. 192.168.1.50), vagy ellenőrizd a tűzfalat (UDP 5353)!'}
                      </p>
                    )}

                    <div className="flex gap-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={manualIp}
                        onChange={(e) => setManualIp(e.target.value)}
                        placeholder="Chromecast IP (pl. 192.168.1.50)"
                        className="h-11 flex-1 min-w-0 rounded-xl border border-white/[0.1] bg-[var(--app-bg)] px-3 text-base sm:text-xs text-white placeholder-[#6B7280] focus:border-[var(--app-accent)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={probingIp || !manualIp.trim()}
                        onClick={handleAddManualIp}
                        className="flex h-11 shrink-0 items-center justify-center rounded-xl border border-white/[0.12] bg-[var(--app-surface-2)] px-3.5 text-xs font-semibold text-white hover:bg-white/[0.1] disabled:opacity-50"
                      >
                        {probingIp ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Hozzáadás'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleCastNow(false)}
                      disabled={castState.connecting}
                      className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--app-accent)] px-4 text-sm font-semibold text-white transition-colors hover:bg-[var(--app-accent-hover)] disabled:opacity-60"
                    >
                      {castState.connecting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Cast className="h-4 w-4" />
                      )}
                      <span>
                        {castState.connected
                          ? `Újraküldés erre: ${castState.deviceName} (${activeSource?.quality})`
                          : effectiveStartPosition > 15
                          ? `Folytatás TV-n: ${formatTime(effectiveStartPosition)} (${activeSource?.quality})`
                          : `Átküldés Chromecast / Android TV-re (${activeSource?.quality})`}
                      </span>
                    </button>

                    {castState.connected && (
                      <button
                        type="button"
                        onClick={() => handleCastNow(true)}
                        disabled={castState.connecting}
                        className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-white/[0.1] bg-[var(--app-surface-2)] px-4 text-xs font-medium text-[#D1D5DB] hover:bg-white/[0.1] hover:text-white disabled:opacity-60"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Másik TV kiválasztása / újracsatlakozás</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleCopyUrl()}
                      className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-[var(--app-surface-2)] px-3 text-xs font-medium text-white hover:bg-white/[0.1]"
                    >
                      {copied ? (
                        <>
                          <Check className="h-4 w-4 text-emerald-400 shrink-0" />
                          <span>Másolva</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4 shrink-0" />
                          <span>Stream link másolása</span>
                        </>
                      )}
                    </button>
                  </>
                )}
              </div>
            </>
          ) : !title || title === 'TV Átküldés' ? (
            <div className="rounded-xl border border-white/[0.08] bg-[var(--app-surface-2)] p-4 text-sm text-[#D1D5DB]">
              Válassz ki egy filmet vagy sorozatrészt, majd koppints a <strong>TV Cast</strong> vagy az <strong>Átküldés TV-re</strong> gombra a minőség kiválasztásához és a TV-s indításhoz.
            </div>
          ) : resolvedVideo?.embedUrl?.includes('youtube') || resolvedVideo?.trailerYoutubeId ? (
            (() => {
              const ytId =
                resolvedVideo?.trailerYoutubeId ||
                resolvedVideo?.embedUrl?.match(/embed\/([A-Za-z0-9_-]{6,})/)?.[1] ||
                '';
              const isNative = castManager.isNativeAndroid();
              return (
                <div className="rounded-xl border border-white/[0.08] bg-[var(--app-surface-2)] p-4 space-y-3 text-sm text-[#D1D5DB]">
                  {isNative ? (
                    <>
                      <p>
                        Ez a műsor <strong>YouTube</strong> forráson érhető el. Közvetlenül átküldheted a TV-re a telefonos YouTube alkalmazás megnyitása nélkül:
                      </p>
                      <button
                        type="button"
                        disabled={!ytId || castState.connecting}
                        onClick={async () => {
                          if (!ytId) return;
                          setYtCastFailed(false);
                          setStatusMsg('YouTube közvetlen TV-s indítása...');
                          const res = await castManager.castYouTube({
                            videoId: ytId,
                            title,
                            subtitle,
                            posterUrl: posterUrl || resolvedVideo?.posterUrl,
                            startPosition: effectiveStartPosition,
                            durationSeconds: resolvedVideo?.durationSeconds,
                            mediaContext,
                          });
                          setStatusMsg(res.message);
                          if (!res.ok) {
                            setYtCastFailed(true);
                          }
                        }}
                        className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--app-accent)] px-4 text-sm font-semibold text-white hover:bg-[var(--app-accent-hover)] disabled:opacity-60"
                      >
                        {castState.connecting ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Cast className="h-4 w-4" />
                        )}
                        <span>Átküldés TV-re (YouTube app nélkül)</span>
                      </button>

                      {ytCastFailed && ytId && (
                        <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 p-3 space-y-2.5">
                          <p className="text-xs text-amber-200">
                            A közvetlen YouTube-átküldés most nem sikerült. Átküldheted helyette a telefonodon lévő YouTube alkalmazásból is:
                          </p>
                          <button
                            type="button"
                            onClick={async () => {
                              const opened = await castManager.openYouTubeInApp(ytId, effectiveStartPosition);
                              if (!opened) {
                                setStatusMsg('Nem található megnyitható YouTube alkalmazás vagy böngésző.');
                              }
                            }}
                            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-white/[0.12] px-4 text-xs font-semibold text-white hover:bg-white/[0.2]"
                          >
                            <ExternalLink className="h-4 w-4 shrink-0" />
                            <span>Megnyitás a YouTube appban (átküldés onnan)</span>
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <p>
                        Ez a videó <strong>YouTube</strong> beágyazással érhető el. A böngészős Google Cast nem tud közvetlenül YouTube-ot átküldeni saját alkalmazás nélkül, viszont:
                      </p>
                      <ul className="list-disc pl-4 space-y-1 text-xs text-[#9CA3AF]">
                        <li>A <strong>JobbMintATv Android alkalmazás</strong> közvetlenül átküldi a TV-re a YouTube app megnyitása nélkül.</li>
                        <li>Böngészőből a beépített lejátszójában azonnal nézhető, vagy Chrome asztali menüből („Átküldés…”) a teljes lap is TV-re tehető.</li>
                      </ul>
                      {ytId && (
                        <a
                          href={`https://www.youtube.com/watch?v=${ytId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--app-accent)] hover:underline"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>Megnyitás külön YouTube lapon (opcionális)</span>
                        </a>
                      )}
                    </>
                  )}
                </div>
              );
            })()
          ) : resolvedVideo?.embedUrl ? (
            <div className="rounded-xl border border-white/[0.08] bg-[var(--app-surface-2)] p-4 space-y-3 text-sm text-[#D1D5DB]">
              {castManager.isNativeAndroid() ? (
                <>
                  <p>
                    Ez a videó külső beágyazott lejátszóban van (pl. VOE / Filemoon). Az alkalmazás a saját hálózatodon keresztül megpróbálja kinyerni a közvetlen streamet és külső app nélkül átküldeni a TV-re:
                  </p>
                  <button
                    type="button"
                    disabled={castState.connecting}
                    onClick={async () => {
                      if (!resolvedVideo.embedUrl) return;
                      setStatusMsg('Videófolyam kinyerése a külső lejátszóból (ez eltarthat 5-25 másodpercig)...');
                      const res = await castManager.castEmbed({
                        embedUrl: resolvedVideo.embedUrl,
                        title,
                        subtitle,
                        posterUrl: posterUrl || resolvedVideo.posterUrl,
                        startPosition: effectiveStartPosition,
                        durationSeconds: resolvedVideo.durationSeconds,
                        mediaContext,
                      });
                      setStatusMsg(res.message);
                    }}
                    className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--app-accent)] px-4 text-sm font-semibold text-white hover:bg-[var(--app-accent-hover)] disabled:opacity-60"
                  >
                    {castState.connecting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Cast className="h-4 w-4" />
                    )}
                    <span>Videó kinyerése és átküldése TV-re</span>
                  </button>
                </>
              ) : (
                <div className="space-y-3">
                  <p>
                    Ez a rész külső beágyazott weboldalon van (
                    <strong>
                      {(() => {
                        try {
                          return new URL(resolvedVideo.embedUrl).hostname;
                        } catch {
                          return 'külső oldal';
                        }
                      })()}
                    </strong>
                    ), amely botvédelemmel blokkolja a böngészős/szerveres kinyerést. Nyisd meg a <strong>JobbMintATv Android APK</strong> alkalmazásban — az a saját Wi-Fi-dről, a háttérben automatikusan kinyeri és átküldi a TV-re!
                  </p>

                  <div className="grid grid-cols-2 gap-2">
                    <a
                      href={resolvedVideo.embedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-[var(--app-surface)] px-3 text-xs font-medium text-white hover:bg-white/[0.1]"
                    >
                      <ExternalLink className="h-4 w-4 shrink-0" />
                      <span className="truncate">Megnyitás böngészőben</span>
                    </a>

                    <button
                      type="button"
                      onClick={() => handleCopyUrl(resolvedVideo.embedUrl)}
                      className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/[0.1] bg-[var(--app-surface)] px-3 text-xs font-medium text-white hover:bg-white/[0.1]"
                    >
                      {copied ? (
                        <>
                          <Check className="h-4 w-4 text-emerald-400 shrink-0" />
                          <span>Másolva</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4 shrink-0" />
                          <span>Link másolása</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-white/[0.08] bg-[#1A1D26] p-4 text-sm text-[#D1D5DB]">
              Ehhez az epizódhoz vagy filmhez nem található lejátszható forrás.
            </div>
          )}

          {(statusMsg || castState.statusNotice) && (
            <p className="rounded-xl bg-white/[0.06] px-3.5 py-2.5 text-xs text-[#E5E7EB]">
              {statusMsg || castState.statusNotice}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

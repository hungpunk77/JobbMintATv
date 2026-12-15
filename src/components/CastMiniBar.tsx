import { useState } from 'react';
import {
  Cast,
  ChevronRight,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { castManager } from '../services/castManager';
import type { CastSessionState } from '../types';

interface CastMiniBarProps {
  castState: CastSessionState;
  onOpenCastDialog: () => void;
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

export function CastMiniBar({ castState, onOpenCastDialog }: CastMiniBarProps) {
  const [dragTime, setDragTime] = useState<number | null>(null);
  const [resuming, setResuming] = useState(false);

  if (castState.reconnecting) {
    return (
      <div
        role="region"
        aria-label="TV újracsatlakozás"
        className="fixed bottom-16 md:bottom-0 left-0 right-0 z-30 border-t border-amber-400/25 bg-[var(--app-surface)]/95 backdrop-blur-md px-4 py-3 shadow-2xl"
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-300">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-white">
                {castState.mediaTitle || 'TV Átküldés'}
              </p>
              <p className="truncate text-[11px] text-amber-200">
                {castState.statusNotice || 'Kapcsolat megszakadt — újracsatlakozás...'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => castManager.stopCast()}
            aria-label="Újracsatlakozás leállítása"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.08] text-[#9CA3AF] hover:bg-white/[0.15] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  if (castState.pendingAutoNext) {
    const nextEp = castState.pendingAutoNext;
    return (
      <div
        role="region"
        aria-label="Következő epizód automatikus indítása TV-n"
        className="fixed bottom-16 md:bottom-0 left-0 right-0 z-30 border-t border-[var(--app-accent)]/40 bg-[var(--app-surface)]/95 backdrop-blur-md px-4 py-3 shadow-2xl"
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--app-accent)]/15 text-[var(--app-accent)]">
              <Cast className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-white">
                Következő TV-n: {nextEp.title} · {nextEp.subtitle}
              </p>
              <p className="truncate text-[11px] text-[#9CA3AF] tabular-nums">
                Automatikus indítás {nextEp.countdownSeconds} mp múlva...
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => castManager.playNextCastNow()}
              className="flex h-10 items-center gap-1.5 rounded-xl bg-[var(--app-accent)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--app-accent-hover)]"
            >
              <span>Indítás most</span>
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => castManager.cancelAutoNext()}
              className="flex h-10 items-center justify-center rounded-xl bg-white/[0.1] px-3.5 text-xs font-medium text-white hover:bg-white/[0.18]"
            >
              Leállítás
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!castState.connected && castState.lastDroppedCast) {
    const dropped = castState.lastDroppedCast;
    return (
      <div
        role="region"
        aria-label="Félbeszakadt TV lejátszás folytatása"
        className="fixed bottom-16 md:bottom-0 left-0 right-0 z-30 border-t border-[var(--app-accent)]/35 bg-[var(--app-surface)]/95 backdrop-blur-md px-4 py-2.5 shadow-2xl"
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--app-accent)]/15 text-[var(--app-accent)]">
              <Cast className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-white">
                {dropped.title}
                {dropped.subtitle ? ` · ${dropped.subtitle}` : ''}
              </p>
              <p className="truncate text-[11px] text-[#9CA3AF] tabular-nums">
                Megszakadt · Folytatás innen: {formatTime(dropped.positionSeconds)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={resuming || castState.connecting}
              onClick={async () => {
                setResuming(true);
                await castManager.resumeLastDroppedCast();
                setResuming(false);
              }}
              className="flex h-10 items-center gap-1.5 rounded-xl bg-[var(--app-accent)] px-3.5 text-xs font-semibold text-white hover:bg-[var(--app-accent-hover)] disabled:opacity-60"
            >
              {resuming || castState.connecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
              <span>Folytatás TV-n</span>
            </button>

            <button
              type="button"
              onClick={() => castManager.dismissLastDroppedCast()}
              aria-label="Értesítés bezárása"
              className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/[0.08] text-[#9CA3AF] hover:bg-white/[0.15] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!castState.connected) return null;

  const isPlaying = castState.playerState === 'PLAYING';
  const volPercent = Math.round((castState.muted ? 0 : castState.volume) * 100);
  const displayedTime = dragTime ?? castState.currentTime;

  const commitSeek = (target: number) => {
    setDragTime(null);
    castManager.seekTo(target);
  };

  return (
    <div
      role="region"
      aria-label="TV távirányító vezérlősáv"
      className="fixed bottom-16 md:bottom-0 left-0 right-0 z-30 border-t border-white/[0.12] bg-[var(--app-surface)]/95 backdrop-blur-md px-4 py-2.5 shadow-2xl"
    >
      <div className="mx-auto max-w-7xl space-y-2">
        {castState.statusNotice && (
          <p className="truncate text-[11px] font-medium text-emerald-300">
            {castState.statusNotice}
          </p>
        )}

        {/* Seek bar row */}
        {castState.duration > 0 && (
          <div className="flex items-center gap-2.5 text-[11px] text-[#9CA3AF] tabular-nums">
            <span className="w-11 text-right shrink-0">{formatTime(displayedTime)}</span>
            <input
              type="range"
              aria-label="Tekerés a filmben"
              min={0}
              max={castState.duration}
              value={displayedTime}
              onPointerDown={() => setDragTime(castState.currentTime)}
              onChange={(e) => setDragTime(Number(e.target.value))}
              onPointerUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
              onTouchEnd={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
              onKeyUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
              className="h-1.5 flex-1 cursor-pointer accent-[var(--app-accent)]"
            />
            <span className="w-11 shrink-0">{formatTime(castState.duration)}</span>
          </div>
        )}

        {/* Controls row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onOpenCastDialog}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--app-accent)]/15 text-[var(--app-accent)]">
              <Cast className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-white">
                {castState.mediaTitle || 'Lejátszás TV-n'}
              </p>
              <p className="truncate text-[11px] text-[#9CA3AF]">
                {castState.deviceName || 'TV'} · {castState.quality}
              </p>
            </div>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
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
              aria-label={isPlaying ? 'Szünet' : 'Folytatás'}
              className="flex h-11 w-12 items-center justify-center rounded-xl bg-[var(--app-accent)] text-white hover:bg-[var(--app-accent-hover)]"
            >
              {isPlaying ? (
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

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => castManager.toggleMute()}
              aria-label={castState.muted ? 'Hang visszakapcsolása' : 'Némítás'}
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
              className="w-20 sm:w-28 h-1.5 cursor-pointer accent-[var(--app-accent)]"
            />

            <button
              type="button"
              onClick={() => castManager.stopCast()}
              aria-label="Átküldés leállítása"
              className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/[0.08] text-[#9CA3AF] hover:bg-white/[0.15] hover:text-white"
            >
              <Square className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

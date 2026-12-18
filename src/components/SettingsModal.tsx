import { useState } from 'react';
import { Check, Minus, Plus, RotateCcw, Settings, SkipForward, Type, X } from 'lucide-react';
import {
  FONT_SCALE_OPTIONS,
  type FontScaleOption,
  loadAutoPlayNext,
  loadCustomApiBase,
  loadFontScale,
  loadPreferredQuality,
  saveAutoPlayNext,
  saveCustomApiBase,
  saveFontScale,
  savePreferredQuality,
} from '../services/storage';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onApiBaseSaved?: () => void;
}

const QUALITY_OPTIONS = ['1080p', '720p', '480p', '360p'];

export function SettingsModal({ open, onClose, onApiBaseSaved }: SettingsModalProps) {
  const [fontScale, setFontScale] = useState<FontScaleOption>(() => loadFontScale());
  const [preferredQuality, setPreferredQuality] = useState<string>(() => loadPreferredQuality());
  const [autoPlayNext, setAutoPlayNext] = useState<boolean>(() => loadAutoPlayNext());
  const [apiBaseInput, setApiBaseInput] = useState<string>(() => loadCustomApiBase());
  const [savedFeedback, setSavedFeedback] = useState(false);

  if (!open) return null;

  const currentIdx = FONT_SCALE_OPTIONS.findIndex((o) => o.id === fontScale);
  const currentOption = FONT_SCALE_OPTIONS[currentIdx] || FONT_SCALE_OPTIONS[0];

  const handleSelectFontScale = (next: FontScaleOption) => {
    setFontScale(next);
    saveFontScale(next);
  };

  const stepFontScale = (delta: -1 | 1) => {
    const nextIdx = Math.max(0, Math.min(FONT_SCALE_OPTIONS.length - 1, currentIdx + delta));
    handleSelectFontScale(FONT_SCALE_OPTIONS[nextIdx].id);
  };

  const handleSelectQuality = (q: string) => {
    setPreferredQuality(q);
    savePreferredQuality(q);
  };

  const handleToggleAutoPlayNext = () => {
    const next = !autoPlayNext;
    setAutoPlayNext(next);
    saveAutoPlayNext(next);
  };

  const handleSaveApiBase = () => {
    saveCustomApiBase(apiBaseInput);
    setSavedFeedback(true);
    setTimeout(() => setSavedFeedback(false), 2000);
    onApiBaseSaved?.();
  };

  const handleResetApiBase = () => {
    setApiBaseInput('');
    saveCustomApiBase('');
    setSavedFeedback(true);
    setTimeout(() => setSavedFeedback(false), 2000);
    onApiBaseSaved?.();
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

        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3.5">
          <h2 className="font-display text-lg font-semibold text-white flex items-center gap-2">
            <Settings className="h-5 w-5 text-[var(--app-accent)]" />
            <span>Beállítások</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Bezárás"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-[#9CA3AF] hover:bg-white/[0.08] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 space-y-6">
          {/* Font size settings */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Type className="h-4 w-4 text-[var(--app-accent)]" />
                <span>Betűméret</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => stepFontScale(-1)}
                  disabled={currentIdx <= 0}
                  aria-label="Betűméret csökkentése"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.1] bg-[var(--app-surface-2)] text-white disabled:opacity-40 hover:bg-white/[0.1]"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span className="min-w-[4rem] text-center text-xs font-semibold text-[#D1D5DB] tabular-nums">
                  {currentOption.percentLabel}
                </span>
                <button
                  type="button"
                  onClick={() => stepFontScale(1)}
                  disabled={currentIdx >= FONT_SCALE_OPTIONS.length - 1}
                  aria-label="Betűméret növelése"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.1] bg-[var(--app-surface-2)] text-white disabled:opacity-40 hover:bg-white/[0.1]"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {FONT_SCALE_OPTIONS.map((opt) => {
                const active = opt.id === fontScale;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectFontScale(opt.id)}
                    className={`flex min-h-[50px] flex-col items-center justify-center rounded-xl border px-2.5 py-2 text-center transition-colors ${
                      active
                        ? 'border-[var(--app-accent)] bg-[var(--app-accent)]/15 text-white'
                        : 'border-white/[0.08] bg-[var(--app-surface-2)] text-[#D1D5DB] hover:bg-white/[0.08]'
                    }`}
                  >
                    <span className="text-xs font-semibold">{opt.label}</span>
                    <span className="text-[11px] text-[#9CA3AF] tabular-nums">{opt.percentLabel}</span>
                  </button>
                );
              })}
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[var(--app-bg)] p-3.5 space-y-1">
              <p className="text-xs font-semibold text-[var(--app-accent)]">Előnézet</p>
              <p className="text-sm font-semibold text-white">A bűn művészete · 1. évad 1. rész</p>
              <p className="text-xs text-[#9CA3AF]">
                Ez a szövegméret azonnal érvénybe lép a teljes alkalmazásban, filmkártyákon és lejátszóban.
              </p>
            </div>
          </section>

          {/* Default playback / cast quality */}
          <section className="space-y-2.5">
            <p className="text-sm font-semibold text-white">Alapértelmezett videóminőség</p>
            <div className="grid grid-cols-4 gap-2">
              {QUALITY_OPTIONS.map((q) => {
                const active = preferredQuality === q;
                return (
                  <button
                    key={q}
                    type="button"
                    onClick={() => handleSelectQuality(q)}
                    className={`min-h-[44px] rounded-xl border text-xs font-semibold tabular-nums transition-colors ${
                      active
                        ? 'border-[var(--app-accent)] bg-[var(--app-accent)]/15 text-white'
                        : 'border-white/[0.08] bg-[var(--app-surface-2)] text-[#D1D5DB] hover:bg-white/[0.08]'
                    }`}
                  >
                    {q}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Auto-play next episode toggle */}
          <section className="border-t border-white/[0.08] pt-4">
            <button
              type="button"
              role="switch"
              aria-checked={autoPlayNext}
              onClick={handleToggleAutoPlayNext}
              className="flex min-h-[44px] w-full items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[var(--app-surface-2)] px-3.5 py-3 text-left transition-colors hover:bg-white/[0.08]"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <SkipForward className="h-4 w-4 shrink-0 text-[var(--app-accent)]" />
                  <span>Következő rész automatikus indítása</span>
                </div>
                <p className="text-xs text-[#9CA3AF]">
                  Sorozatoknál az epizód végén automatikusan elindítja a következő részt a lejátszóban és TV Cast közben is.
                </p>
              </div>
              <span
                aria-hidden="true"
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                  autoPlayNext ? 'bg-[var(--app-accent)]' : 'bg-white/20'
                }`}
              >
                <span
                  className={`inline-block h-6 w-6 rounded-full bg-white shadow transition-transform ${
                    autoPlayNext ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          </section>

          {/* Custom Backend Server URL */}
          <section className="space-y-2.5 border-t border-white/[0.08] pt-4">
            <p className="text-sm font-semibold text-white">Háttérszerver címe (opcionális)</p>
            <p className="text-xs text-[#9CA3AF]">
              Az Android alkalmazáshoz alapból nem kell saját szerver. Csak akkor állítsd be, ha saját háttérszervert (pl. Arch Linuxon) futtatsz — ilyenkor add meg a címét (pl. http://192.168.1.x:3000).
            </p>
            <div className="flex gap-2">
              <input
                type="url"
                value={apiBaseInput}
                onChange={(e) => setApiBaseInput(e.target.value)}
                placeholder="https://..."
                className="h-11 flex-1 min-w-0 rounded-xl border border-white/[0.1] bg-[var(--app-bg)] px-3 text-base sm:text-xs text-white placeholder-[#6B7280] focus:border-[var(--app-accent)] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleSaveApiBase}
                className="flex h-11 items-center gap-1.5 rounded-xl bg-[var(--app-accent)] px-4 text-xs font-semibold text-white hover:bg-[var(--app-accent-hover)]"
              >
                {savedFeedback ? <Check className="h-4 w-4" /> : <span>Mentés</span>}
              </button>
              {apiBaseInput && (
                <button
                  type="button"
                  onClick={handleResetApiBase}
                  aria-label="Alapértelmezett szerver visszaállítása"
                  className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/[0.1] bg-[var(--app-surface-2)] text-[#D1D5DB] hover:text-white"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

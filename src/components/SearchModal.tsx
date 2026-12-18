import { useEffect, useRef, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { searchMedia } from '../services/api';
import type { ContentSource, MediaItem, WatchProgressEntry } from '../types';
import { MediaCard } from './MediaCard';

interface SearchModalProps {
  open: boolean;
  contentSource: ContentSource;
  onClose: () => void;
  favorites: Set<string>;
  progressMap: Record<string, WatchProgressEntry>;
  onSelect: (item: MediaItem) => void;
  onToggleFavorite: (item: MediaItem) => void;
}

export function SearchModal({
  open,
  contentSource,
  onClose,
  favorites,
  progressMap,
  onSelect,
  onToggleFavorite,
}: SearchModalProps) {
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'movie' | 'series'>('all');
  const [results, setResults] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setError(null);
      return;
    }

    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const items = await searchMedia(
          trimmed,
          contentSource === 'sorozatok' ? 'series' : typeFilter,
          contentSource
        );
        setResults(items);
      } catch (err) {
        setError((err as Error).message || 'Hiba a keresés közben.');
      } finally {
        setLoading(false);
      }
    }, 280);

    return () => window.clearTimeout(timer);
  }, [query, typeFilter, open, contentSource]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[var(--app-bg)]/98 backdrop-blur-md">
      <div className="border-b border-white/[0.08] bg-[var(--app-bg)] px-4 py-3 pt-safe">
        <div className="mx-auto flex max-w-5xl flex-col gap-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]" />
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  contentSource === 'sorozatok'
                    ? 'Sorozat keresése (magyar vagy angol cím)...'
                    : 'Film vagy sorozat keresése...'
                }
                className="h-12 w-full rounded-xl border border-white/[0.12] bg-[var(--app-surface)] pl-10 pr-10 text-base sm:text-sm text-white placeholder-[#6B7280] focus:border-[var(--app-accent)] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Szöveg törlése"
                  className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-[#9CA3AF] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              className="flex h-12 min-w-[44px] items-center justify-center rounded-xl bg-[var(--app-surface-2)] px-4 text-sm font-medium text-white hover:bg-white/[0.12]"
            >
              Mégse
            </button>
          </div>

          {contentSource !== 'sorozatok' && (
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'Mind' },
                  { id: 'movie', label: 'Csak filmek' },
                  { id: 'series', label: 'Csak sorozatok' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTypeFilter(opt.id)}
                  className={`min-h-[40px] rounded-lg px-3.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    typeFilter === opt.id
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
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-5">
        <div className="mx-auto max-w-5xl">
          {query.trim().length < 2 ? (
            <div className="py-16 text-center text-sm text-[#9CA3AF]">
              {contentSource === 'sorozatok'
                ? 'Írj be legalább 2 karaktert a sorozatok közötti kereséshez.'
                : 'Írj be legalább 2 karaktert a filmek és sorozatok közötti kereséshez.'}
            </div>
          ) : loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-[#9CA3AF]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--app-accent)]" />
              <span>Keresés...</span>
            </div>
          ) : error ? (
            <div className="py-12 text-center text-sm text-rose-400">{error}</div>
          ) : results.length === 0 ? (
            <div className="py-16 text-center text-sm text-[#9CA3AF]">
              Nincs találat a(z) „{query}” keresésre ebben a kategóriában.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {results.map((item) => (
                <MediaCard
                  key={item.slug}
                  item={item}
                  isFavorite={favorites.has(item.slug)}
                  progress={progressMap[item.slug]}
                  onSelect={(it) => {
                    onSelect(it);
                  }}
                  onToggleFavorite={onToggleFavorite}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

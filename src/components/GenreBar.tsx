import { SlidersHorizontal, X } from 'lucide-react';
import type { GenreOption, SortOption } from '../types';

interface GenreBarProps {
  genres: GenreOption[];
  selectedGenre: string;
  selectedSort: SortOption;
  onGenreChange: (slug: string) => void;
  onSortChange: (sort: SortOption) => void;
  showAllModal: boolean;
  onToggleAllModal: (open: boolean) => void;
}

const SORT_OPTIONS: { id: SortOption; label: string }[] = [
  { id: 'friss', label: 'Legfrissebb' },
  { id: 'nepszeru', label: 'Népszerű' },
  { id: 'imdb', label: 'IMDb értékelés' },
  { id: 'ev', label: 'Évjárat' },
  { id: 'latogato', label: 'Legnézettebb' },
  { id: 'cim', label: 'Névsor (A–Z)' },
];

export function GenreBar({
  genres,
  selectedGenre,
  selectedSort,
  onGenreChange,
  onSortChange,
  showAllModal,
  onToggleAllModal,
}: GenreBarProps) {
  const activeGenreLabel = genres.find((g) => g.slug === selectedGenre)?.label;

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
          <button
            type="button"
            onClick={() => onToggleAllModal(true)}
            className="flex min-h-[40px] items-center gap-2 rounded-lg bg-[var(--app-surface-2)] border border-white/[0.1] px-3.5 text-xs font-semibold text-white whitespace-nowrap shrink-0 hover:bg-white/[0.12] transition-colors"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--app-accent)]" />
            <span>{activeGenreLabel ? `Műfaj: ${activeGenreLabel}` : 'Műfajok'}</span>
          </button>

          <button
            type="button"
            onClick={() => onGenreChange('')}
            className={`min-h-[40px] rounded-lg px-3.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              selectedGenre === ''
                ? 'bg-[var(--app-accent)] text-white'
                : 'bg-[var(--app-surface)] text-[#9CA3AF] hover:text-white border border-white/[0.06]'
            }`}
          >
            Összes
          </button>

          {genres.slice(0, 12).map((genre) => {
            const active = selectedGenre === genre.slug;
            return (
              <button
                key={genre.slug}
                type="button"
                onClick={() => onGenreChange(active ? '' : genre.slug)}
                className={`min-h-[40px] rounded-lg px-3.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[var(--app-accent)] text-white'
                    : 'bg-[var(--app-surface)] text-[#9CA3AF] hover:text-white border border-white/[0.06]'
                }`}
              >
                {genre.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {SORT_OPTIONS.map((opt) => {
            const active = selectedSort === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onSortChange(opt.id)}
                className={`min-h-[36px] rounded-md px-3 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-white/15 text-white'
                    : 'text-[#9CA3AF] hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {showAllModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm"
          onClick={() => onToggleAllModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-t-3xl sm:rounded-2xl border border-white/[0.1] bg-[var(--app-surface)] p-5 max-h-[82vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/20 sm:hidden" />
            <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
              <h2 className="font-display text-lg font-semibold text-white">
                Műfaj kiválasztása
              </h2>
              <button
                type="button"
                onClick={() => onToggleAllModal(false)}
                aria-label="Bezárás"
                className="flex h-11 w-11 items-center justify-center rounded-xl text-[#9CA3AF] hover:bg-white/[0.08] hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-2 overflow-y-auto pb-4">
              <button
                type="button"
                onClick={() => {
                  onGenreChange('');
                  onToggleAllModal(false);
                }}
                className={`min-h-[44px] rounded-xl px-3 text-sm font-medium text-left transition-colors ${
                  selectedGenre === ''
                    ? 'bg-[var(--app-accent)] text-white'
                    : 'bg-[var(--app-surface-2)] text-[#D1D5DB] hover:bg-white/[0.1]'
                }`}
              >
                Összes műfaj
              </button>
              {genres.map((g) => {
                const active = selectedGenre === g.slug;
                return (
                  <button
                    key={g.slug}
                    type="button"
                    onClick={() => {
                      onGenreChange(g.slug);
                      onToggleAllModal(false);
                    }}
                    className={`min-h-[44px] rounded-xl px-3 text-sm font-medium text-left transition-colors ${
                      active
                        ? 'bg-[var(--app-accent)] text-white'
                        : 'bg-[var(--app-surface-2)] text-[#D1D5DB] hover:bg-white/[0.1]'
                    }`}
                  >
                    {g.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

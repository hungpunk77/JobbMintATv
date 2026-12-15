import { useState } from 'react';
import { Film, Heart, Tv } from 'lucide-react';
import type { MediaItem, WatchProgressEntry } from '../types';

interface MediaCardProps {
  item: MediaItem;
  isFavorite: boolean;
  progress?: WatchProgressEntry;
  onSelect: (item: MediaItem) => void;
  onToggleFavorite: (item: MediaItem) => void;
}

export function MediaCard({
  item,
  isFavorite,
  progress,
  onSelect,
  onToggleFavorite,
}: MediaCardProps) {
  const [imgError, setImgError] = useState(false);

  const progressPct =
    progress && progress.durationSeconds > 0
      ? Math.min(100, Math.round((progress.positionSeconds / progress.durationSeconds) * 100))
      : 0;

  return (
    <article className="group relative flex flex-col">
      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-[var(--app-surface)] border border-white/[0.08]">
        <button
          type="button"
          onClick={() => onSelect(item)}
          className="block h-full w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)]"
          aria-label={`${item.title} megnyitása`}
        >
          {!imgError && item.posterUrl ? (
            <img
              src={item.posterUrl}
              alt={item.title}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setImgError(true)}
              className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[var(--app-surface-2)] via-[var(--app-surface)] to-[var(--app-bg)] p-4 text-center">
              {item.type === 'series' ? (
                <Tv className="mb-2 h-8 w-8 text-white/30" />
              ) : (
                <Film className="mb-2 h-8 w-8 text-white/30" />
              )}
              <span className="line-clamp-3 text-xs font-medium text-white/60">
                {item.title}
              </span>
            </div>
          )}

          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(item);
          }}
          aria-label={isFavorite ? 'Eltávolítás a kedvencekből' : 'Hozzáadás a kedvencekhez'}
          className="absolute right-1.5 top-1.5 flex h-11 w-11 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm transition-colors hover:bg-black/80 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)]"
        >
          <Heart
            className={`h-5 w-5 transition-colors ${
              isFavorite ? 'fill-[var(--app-accent)] text-[var(--app-accent)]' : 'text-white/85'
            }`}
          />
        </button>

        {progressPct > 2 && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
            <div
              className="h-full bg-[var(--app-accent)]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => onSelect(item)}
        className="mt-2.5 flex flex-col text-left focus-visible:outline-none"
      >
        <h3 className="line-clamp-1 text-sm font-semibold text-[#F4F5F7] group-hover:text-white">
          {item.title}
        </h3>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-[#9CA3AF] tabular-nums">
          <span>{item.type === 'series' ? 'Sorozat' : 'Film'}</span>
          {item.year && (
            <>
              <span aria-hidden="true">·</span>
              <span>{item.year}</span>
            </>
          )}
          {item.imdb && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-[#F59E0B] font-medium">IMDb {item.imdb}</span>
            </>
          )}
          {item.subtitled && (
            <>
              <span aria-hidden="true">·</span>
              <span>Feliratos</span>
            </>
          )}
        </div>
      </button>
    </article>
  );
}

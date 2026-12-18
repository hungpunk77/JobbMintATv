import { ArrowLeftRight, Cast, Search, Settings } from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';
import type { CastSessionState, ContentSource } from '../types';

export type NavTab = 'home' | 'movies' | 'series' | 'favorites';

interface TopBarProps {
  activeTab: NavTab;
  contentSource: ContentSource;
  onToggleSource: () => void;
  onTabChange: (tab: NavTab) => void;
  onOpenSearch: () => void;
  onOpenCastManager: () => void;
  onOpenSettings: () => void;
  castState: CastSessionState;
}

export function TopBar({
  activeTab,
  contentSource,
  onToggleSource,
  onTabChange,
  onOpenSearch,
  onOpenCastManager,
  onOpenSettings,
  castState,
}: TopBarProps) {
  const navItems: { id: NavTab; label: string }[] =
    contentSource === 'sorozatok'
      ? [
          { id: 'home', label: 'Felfedezés' },
          { id: 'series', label: 'Sorozatok' },
          { id: 'favorites', label: 'Kedvencek' },
        ]
      : [
          { id: 'home', label: 'Felfedezés' },
          { id: 'movies', label: 'Filmek' },
          { id: 'series', label: 'Sorozatok' },
          { id: 'favorites', label: 'Kedvencek' },
        ];

  return (
    <header className="sticky top-0 z-30 h-14 w-full border-b border-white/[0.08] bg-[var(--app-bg)]/90 backdrop-blur-md pt-safe">
      <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-2 sm:gap-6 px-3 sm:px-6">
        <button
          type="button"
          onClick={onToggleSource}
          aria-label={
            contentSource === 'sorozatok'
              ? 'Váltás JobbMintATv oldalra'
              : 'Váltás Sorozatok oldalra'
          }
          title={
            contentSource === 'sorozatok'
              ? 'Kattints a JobbMintATv módra váltáshoz'
              : 'Kattints a Sorozatok módra váltáshoz'
          }
          className="inline-flex min-h-[40px] sm:min-h-[44px] min-w-0 items-center gap-1 sm:gap-1.5 font-display text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)] rounded-lg px-1 -ml-1 hover:bg-white/[0.06] transition-colors"
        >
          <span className="truncate">{contentSource === 'sorozatok' ? 'Sorozatok' : 'JobbMintATv'}</span>
          <ArrowLeftRight className="h-3.5 w-3.5 shrink-0 text-[var(--app-accent)]" />
        </button>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onTabChange(item.id)}
                className={`whitespace-nowrap shrink-0 py-1.5 transition-colors border-b-2 ${
                  active
                    ? 'border-[var(--app-accent)] text-white'
                    : 'border-transparent text-[#9CA3AF] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <PWAInstallButton />

          <button
            type="button"
            onClick={onOpenCastManager}
            aria-label="TV átküldés kezelése"
            className={`flex h-10 w-10 sm:h-11 sm:w-auto sm:min-w-[44px] items-center justify-center gap-2 rounded-xl sm:px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)] ${
              castState.connected
                ? 'bg-[var(--app-accent)] text-white'
                : 'text-[#D1D5DB] hover:bg-white/[0.07] hover:text-white'
            }`}
          >
            <Cast className="h-5 w-5" />
            <span className="hidden sm:inline">
              {castState.connected ? castState.deviceName || 'TV aktív' : 'TV Cast'}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Beállítások"
            className="flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-xl text-[#D1D5DB] transition-colors hover:bg-white/[0.07] hover:text-white shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)]"
          >
            <Settings className="h-5 w-5" />
          </button>

          <button
            type="button"
            onClick={onOpenSearch}
            aria-label="Keresés filmek és sorozatok között"
            className="flex h-10 w-10 sm:h-11 sm:w-auto sm:min-w-[44px] items-center justify-center gap-2 rounded-xl bg-white/[0.08] sm:px-3.5 text-sm font-medium text-white transition-colors hover:bg-white/[0.14] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)]"
          >
            <Search className="h-4 w-4" />
            <span className="hidden sm:inline">Keresés</span>
          </button>
        </div>
      </div>
    </header>
  );
}

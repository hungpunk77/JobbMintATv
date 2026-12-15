import { Compass, Film, Heart, Tv } from 'lucide-react';
import type { ContentSource } from '../types';
import type { NavTab } from './TopBar';

interface BottomNavProps {
  activeTab: NavTab;
  contentSource: ContentSource;
  onTabChange: (tab: NavTab) => void;
  favoritesCount: number;
}

export function BottomNav({
  activeTab,
  contentSource,
  onTabChange,
  favoritesCount,
}: BottomNavProps) {
  const allTabs: { id: NavTab; label: string; icon: typeof Compass }[] = [
    { id: 'home', label: 'Felfedezés', icon: Compass },
    { id: 'movies', label: 'Filmek', icon: Film },
    { id: 'series', label: 'Sorozatok', icon: Tv },
    { id: 'favorites', label: favoritesCount > 0 ? `Kedvencek (${favoritesCount})` : 'Kedvencek', icon: Heart },
  ];

  const tabs =
    contentSource === 'sorozatok' ? allTabs.filter((t) => t.id !== 'movies') : allTabs;

  return (
    <nav
      aria-label="Fő navigáció"
      className="fixed bottom-0 left-0 right-0 z-30 md:hidden border-t border-white/[0.08] bg-[var(--app-bg)]/92 backdrop-blur-md pb-safe"
    >
      <div className={`grid h-16 ${contentSource === 'sorozatok' ? 'grid-cols-3' : 'grid-cols-4'} items-center`}>
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`flex min-h-[44px] flex-col items-center justify-center gap-1 transition-colors focus-visible:outline-none ${
                active ? 'text-[var(--app-accent)]' : 'text-[#9CA3AF] hover:text-white'
              }`}
            >
              <Icon className={`h-5 w-5 ${active && tab.id === 'favorites' ? 'fill-[var(--app-accent)]' : ''}`} />
              <span className="text-[11px] font-medium tracking-tight truncate max-w-[92px]">
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        aria-label="Webapp telepítése"
        className="flex h-11 min-w-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/[0.12] bg-[var(--app-surface)] px-2.5 text-xs font-medium text-white transition-colors hover:bg-white/[0.1] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)]"
      >
        <Download className="h-4 w-4 text-[var(--app-accent)]" />
        <span className="hidden sm:inline">Telepítés</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-md rounded-t-3xl sm:rounded-2xl border border-white/[0.1] bg-[var(--app-surface)] p-5 space-y-4 pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-semibold text-white">
                  Alkalmazás telepítése
                </h2>
                <p className="mt-0.5 text-xs text-[#9CA3AF]">
                  Használd önálló alkalmazásként a telefonodon vagy gépeden
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Bezárás"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#9CA3AF] hover:bg-white/[0.08] hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {isIOS ? (
              <div className="rounded-xl border border-white/[0.08] bg-[var(--app-surface-2)] p-4 text-sm text-[#D1D5DB] space-y-2.5">
                <p className="flex items-center gap-2 font-medium text-white">
                  <Share className="h-4 w-4 text-[var(--app-accent)] shrink-0" />
                  <span>Telepítés iPhone / iPad Safari böngészőben:</span>
                </p>
                <ol className="list-decimal pl-5 space-y-1.5 text-xs leading-relaxed">
                  <li>Koppints a Safari alsó vagy felső eszköztárán a <strong>Megosztás</strong> ikonra.</li>
                  <li>Görgess le, és válaszd a <strong>Kezdőképernyőhöz adás</strong> opciót.</li>
                  <li>Erősítsd meg a jobb felső sarokban a <strong>Hozzáadás</strong> gombbal.</li>
                </ol>
              </div>
            ) : (
              <div className="rounded-xl border border-white/[0.08] bg-[var(--app-surface-2)] p-4 text-sm text-[#D1D5DB] space-y-2.5">
                <p className="font-medium text-white">
                  Telepítés Chrome / Edge / Android böngészőből:
                </p>
                <ol className="list-decimal pl-5 space-y-1.5 text-xs leading-relaxed">
                  <li>
                    Ha beágyazott előnézetben vagy, először nyisd meg az oldalt önálló böngészőlapon.
                  </li>
                  <li>
                    Android Chrome-ban nyisd meg a jobb felső <strong>⋮ menüt</strong>, majd válaszd az <strong>Alkalmazás telepítése</strong> vagy <strong>Kezdőképernyőhöz adás</strong> menüpontot.
                  </li>
                  <li>
                    Asztali Chrome / Edge-ben kattints a címsor jobb oldalán megjelenő <strong>Telepítés</strong> ikonra.
                  </li>
                </ol>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="flex h-11 w-full items-center justify-center rounded-xl bg-[var(--app-accent)] text-sm font-semibold text-white hover:bg-[var(--app-accent-hover)]"
            >
              Rendben
            </button>
          </div>
        </div>
      )}
    </>
  );
}

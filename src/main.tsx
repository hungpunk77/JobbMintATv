import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import {applyFontScale, loadFontScale} from './services/storage';

applyFontScale(loadFontScale());

if (typeof window !== 'undefined' && !window.Capacitor?.isNativePlatform?.() && 'serviceWorker' in navigator) {
  try {
    registerSW({
      immediate: true,
      onRegisterError() {
        // Ignore SW registration failures in restricted browser contexts (e.g. private mode / auth-gated preview)
      },
    });
  } catch {
    // ignore
  }
}

createRoot(document.getElementById('root')!).render(<App />);

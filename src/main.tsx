import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import {applyFontScale, loadFontScale} from './services/storage';

applyFontScale(loadFontScale());

if (typeof window !== 'undefined' && !window.Capacitor?.isNativePlatform?.()) {
  registerSW({immediate: true});
}

createRoot(document.getElementById('root')!).render(<App />);

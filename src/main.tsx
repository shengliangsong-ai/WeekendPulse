import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

import {
  markPwaUpdateAvailable,
  setPwaRegistration,
  setPwaUpdateHandler,
} from './services/pwaUpdate';

// Register service worker for offline app shell & asset caching,
// and check for updates whenever the Home Screen app returns to foreground.
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    markPwaUpdateAvailable();
  },
  onRegisteredSW(_swUrl, reg) {
    setPwaRegistration(reg);
    if (!reg) return;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void reg.update().catch(() => {});
      }
    });
    window.setInterval(() => {
      if (navigator.onLine) {
        void reg.update().catch(() => {});
      }
    }, 60 * 60 * 1000);
  },
});
setPwaUpdateHandler(updateSW);

// Google Maps Demo Key Quota Defense (Tier 1)
(window as unknown as {gm_authFailure?: () => void}).gm_authFailure = () => {
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};

const origConsoleError = console.error;
console.error = (...args: unknown[]) => {
  origConsoleError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (
    msg.includes('OverQuotaMapError') ||
    msg.includes('QuotaExceededError')
  ) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

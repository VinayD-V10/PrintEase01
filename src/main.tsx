import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary, reloadOnceForNewVersion } from './components/ErrorBoundary';
import { enforceFreshLoginForInstalledApp } from './utils/appInstallSession';

// A freshly installed app must start at the login page (must run before App reads the login).
enforceFreshLoginForInstalledApp();

// After a new deploy, a page that was already open may ask for a screen file that no longer
// exists. Instead of showing an error, quietly reload once to get the new version.
window.addEventListener('vite:preloadError', (event) => {
  if (reloadOnceForNewVersion()) event.preventDefault();
});

(window as any).__PRINT_EASE_MOUNTED__ = true;

// Let the phone draw the logo screen from index.html first, then build the app.
// (Building first kept the phone's own still splash screen up for seconds.)
let mounted = false;
function mount() {
  if (mounted) return;
  mounted = true;
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
requestAnimationFrame(() => setTimeout(mount, 0));
setTimeout(mount, 150); // in case the page is hidden and no frame is drawn

// Keep the app's files on the phone so the next open starts without waiting for the internet
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  });
}


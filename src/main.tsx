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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

(window as any).__PRINT_EASE_MOUNTED__ = true;


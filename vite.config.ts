import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

// Base path configuration for GitHub Pages, custom domains, and local preview
const getBasePath = () => {
  // If explicitly specified by environment variable as a valid path (e.g. '/' or '/PrintEase/')
  const envBase = (process.env.VITE_BASE_PATH || '').trim();
  if (envBase && (envBase.startsWith('/') || envBase.startsWith('./'))) {
    return envBase;
  }
  // When running inside GitHub Actions workflow for Pages
  if (process.env.GITHUB_REPOSITORY) {
    const repoName = process.env.GITHUB_REPOSITORY.split('/')[1];
    if (repoName && repoName.toLowerCase().endsWith('.github.io')) {
      return '/';
    }
    return repoName ? `/${repoName}/` : './';
  }
  // Default root base: universal compatibility across Vercel, Render, and local preview
  return '/';
};

export default defineConfig(() => {
  return {
    base: getBasePath(),
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('.', import.meta.url)),
      },
    },
    build: {
      outDir: 'dist',
      rollupOptions: {
        output: {
          // Every deploy gets new file names, so a browser can never mix old and new files
          entryFileNames: 'assets/index-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});


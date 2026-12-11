/**
 * Verifies that the Vite production build output (dist/index.html) is ready for Vercel deployment
 * and guarantees no private AI Studio screenshot assets leak into dist/assets/aistudio.
 */
const fs = require('fs');
const path = require('path');

const distDir = path.resolve(__dirname, '..', 'dist');
const indexHtmlPath = path.join(distDir, 'index.html');
const distAiStudioDir = path.join(distDir, 'assets', 'aistudio');

if (!fs.existsSync(indexHtmlPath)) {
  console.error('[build-verify] dist/index.html does not exist! Run vite build first.');
  process.exit(1);
}

if (fs.existsSync(distAiStudioDir)) {
  fs.rmSync(distAiStudioDir, { recursive: true, force: true });
  console.log('[build-verify] Removed dist/assets/aistudio from build output.');
}

console.log('[build-verify] Verified dist/index.html for Vercel SPA deployment.');

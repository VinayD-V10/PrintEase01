import dotenv from 'dotenv';
dotenv.config();

import path from 'path';
import fs from 'fs';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import app from './server/app';
import { runGatewayCrashRecoverySync } from './server/routes/payments';
import { purgeExpiredOrders } from './server/routes/orders';
import { checkDatabase, getSupabaseProjectRef } from './server/routes/health';

// Global Process Crash Prevention
process.on('uncaughtException', (err) => {
  console.error('[CRASH_PREVENTION] Intercepted uncaughtException:', err?.message || err);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[CRASH_PREVENTION] Intercepted unhandledRejection at:', promise, 'reason:', reason);
});
async function bootstrapServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const envPort = parseInt(process.env.PORT || '', 10);
  const collidesWithDevProxy =
    !isProd && Boolean(process.env.NGINX_PORT) && String(envPort) === String(process.env.NGINX_PORT);
  let PORT = !isNaN(envPort) && envPort > 0 && !collidesWithDevProxy ? envPort : 3000;
  for (let i = 0; i < process.argv.length; i++) {
    if ((process.argv[i] === '--port' || process.argv[i] === '-p') && process.argv[i + 1]) {
      const parsed = parseInt(process.argv[i + 1], 10);
      if (!isNaN(parsed) && parsed > 0) PORT = parsed;
    } else if (process.argv[i].startsWith('--port=')) {
      const parsed = parseInt(process.argv[i].split('=')[1], 10);
      if (!isNaN(parsed) && parsed > 0) PORT = parsed;
    }
  }

  if (!isProd) {
    // Development mode with Vite middlewares mounted directly inside Express
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    app.use(async (req, res, next) => {
      const url = req.originalUrl;
      if (url.startsWith('/api')) {
        return next();
      }
      try {
        const indexPath = path.resolve(process.cwd(), 'index.html');
        const rawIndex = fs.readFileSync(indexPath, 'utf-8');
        const html = await vite.transformIndexHtml(url, rawIndex);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (e) {
        next(e);
      }
    });
  } else {
    // Standalone production container serving dist/
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.use((_req, res) => {
        res.sendFile(path.resolve(distPath, 'index.html'));
      });
    }
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`PrintEase full-stack server running safely on http://0.0.0.0:${PORT}`);

    // Startup database self-check: makes a wrong project or missing tables obvious in the Render logs
    checkDatabase()
      .then((db) => {
        if (db.ok) {
          console.log(`[DATABASE_OK] Connected to Supabase project "${getSupabaseProjectRef()}" — all tables reachable.`);
        } else {
          console.error(
            `[DATABASE_PROBLEM] Supabase project "${getSupabaseProjectRef()}": ${db.error}. ` +
              (db.missing.length ? `Missing/unreadable tables: ${db.missing.join(', ')}. Run supabase/schema.sql in the SQL Editor.` : '')
          );
        }
      })
      .catch((err) => console.error('[DATABASE_PROBLEM]', err?.message || err));

    // Hourly clean-up even when nobody opens the site: unpaid orders, unpaid files, files older than 7 days
    setInterval(() => {
      purgeExpiredOrders(true).catch((err) => console.warn('[SCHEDULED_PURGE_WARNING]', err?.message || err));
      import('./server/routes/wallet')
        .then((m) => m.settlePendingTopups())
        .catch((err) => console.warn('[SCHEDULED_WALLET_TOPUP_WARNING]', err?.message || err));
      import('./server/backup').then((m) => m.backupIfDue());
    }, 60 * 60 * 1000).unref();

    // Weekly data backup: also checked shortly after every start, so the first one is made right away
    setTimeout(() => {
      import('./server/backup').then((m) => m.backupIfDue());
    }, 60 * 1000).unref();

    // Automatic crash-recovery sync: reconcile any pending/missed gateway payments after server restart
    setTimeout(() => {
      runGatewayCrashRecoverySync()
        .then((res) => {
          if (res.gateway_configured && (res.recovered_success > 0 || res.synced_missing > 0)) {
            console.log('[CRASH_RECOVERY_SYNC]', res);
          }
        })
        .catch((err) => {
          console.warn('[CRASH_RECOVERY_SYNC_WARNING]', err?.message || err);
        });
    }, 3000);
  });

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[SERVER_ERROR] Port ${PORT} is already in use. Exiting cleanly.`);
      process.exit(1);
    } else {
      console.error('[SERVER_ERROR] Server encountered an error:', err);
    }
  });
}

bootstrapServer().catch((err) => {
  console.error('Failed to start PrintEase server:', err);
  process.exit(1);
});

import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { config } from './config';

import healthRouter from './routes/health';
import authRouter from './routes/auth';
import shopStatusRouter from './routes/shopStatus';
import pricingRouter from './routes/pricing';
import uploadRouter from './routes/upload';
import ordersRouter, { getOwnerAnalyticsHandler, cleanupExpiredOrdersHandler } from './routes/orders';
import paymentsRouter, {
  createStandardOrderHandler,
  verifyStandardPaymentHandler,
} from './routes/payments';
import walletRouter from './routes/wallet';
import notificationsRouter from './routes/notifications';
import pushRouter from './routes/push';
import backupsRouter from './routes/backups';
import shopPaymentInfoRouter from './routes/shopPaymentInfo';
import paperStockRouter from './routes/paperStock';
import { optionalAuth, requireOwner } from './middleware/auth';

export function createApp() {
  const app = express();

  // Trust first reverse proxy (Render / Vercel / Cloud Run) so express-rate-limit identifies real client IPs
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Basic security headers for every API response
  app.use((req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (config.isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    // Personal data (orders, payments, documents) must never be kept by shared caches; routes may override
    if (req.path.startsWith('/api')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  // -------------------------------------------------------------
  // Strict Exact-Match CORS Allow-List
  // Configured via comma-separated FRONTEND_URL env var (default https://printease1.vercel.app).
  // Localhost origins are permitted ONLY when NODE_ENV !== 'production'.
  // -------------------------------------------------------------
  const allowedOriginSet = new Set<string>(config.allowedOrigins);

  if (!config.isProduction) {
    allowedOriginSet.add('http://localhost:3000');
    allowedOriginSet.add('http://localhost:5173');
    allowedOriginSet.add('http://127.0.0.1:3000');
    allowedOriginSet.add('http://127.0.0.1:5173');
    const devAppUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
    if (devAppUrl) {
      allowedOriginSet.add(devAppUrl);
    }
  }

  app.use(
    cors({
      origin: (requestOrigin, callback) => {
        // Allow server-to-server requests (webhooks, health checks, curl) with no Origin header
        if (!requestOrigin) return callback(null, true);

        const normalizedOrigin = requestOrigin.trim().replace(/\/+$/, '');
        if (allowedOriginSet.has(normalizedOrigin)) {
          return callback(null, true);
        }

        callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Razorpay-Signature', 'Cache-Control', 'Pragma'],
    })
  );

  // -------------------------------------------------------------
  // Body Parsers & Webhook Raw Body Capture
  // -------------------------------------------------------------
  app.use(cookieParser());
  app.use(
    express.json({
      limit: '15mb',
      verify: (req: any, _res, buf) => {
        // Store raw buffer for cryptographic webhook HMAC verification
        req.rawBody = buf;
      },
    })
  );
  app.use(express.urlencoded({ extended: true, limit: '15mb' }));

  // -------------------------------------------------------------
  // Mount API Endpoints
  // -------------------------------------------------------------
  const mountAll = (prefix: string) => {
    app.use(`${prefix}/health`, healthRouter);
    app.use(`${prefix}/auth`, authRouter);
    app.use(`${prefix}/shop-status`, shopStatusRouter);
    app.use(`${prefix}/pricing`, pricingRouter);
    app.use(`${prefix}/upload`, uploadRouter);
    app.use(`${prefix}/documents`, uploadRouter);
    app.post(`${prefix}/files/cleanup`, requireOwner, cleanupExpiredOrdersHandler);
    app.use(`${prefix}/files`, uploadRouter);
    app.use(`${prefix}/orders`, ordersRouter);
    app.get(`${prefix}/reports/analytics`, requireOwner, getOwnerAnalyticsHandler);
    app.use(`${prefix}/payments`, paymentsRouter);
    app.post(`${prefix}/create-order`, optionalAuth, createStandardOrderHandler);
    app.post(`${prefix}/verify-payment`, optionalAuth, verifyStandardPaymentHandler);
    app.use(`${prefix}/wallet`, walletRouter);
    app.use(`${prefix}/notifications`, notificationsRouter);
    app.use(`${prefix}/push`, pushRouter);
    app.use(`${prefix}/backups`, backupsRouter);
    app.use(`${prefix}/shop-payment-info`, shopPaymentInfoRouter);
    app.use(`${prefix}/paper-stock`, paperStockRouter);
  };

  mountAll('/api');

  // API root health check endpoint
  app.get('/api', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'PrintEase Backend API',
      version: '2.0.0',
      status: 'healthy',
      timestamp: new Date().toISOString(),
    });
  });

  // -------------------------------------------------------------
  // 404 JSON Handler for Unrecognized API Routes
  // -------------------------------------------------------------
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      error: 'API route not found.',
      ok: false,
    });
  });

  // -------------------------------------------------------------
  // Global Error Handler
  // -------------------------------------------------------------
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[UNHANDLED_ERROR]', err);
    res.status(err.status || 500).json({
      error: err.message || 'Internal server error.',
      ok: false,
    });
  });

  return app;
}

const app = createApp();
export default app;

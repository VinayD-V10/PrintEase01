/**
 * Owner-only backups.
 * GET  /api/backups                 -> list of backup files (newest first)
 * POST /api/backups                 -> make a backup now
 * GET  /api/backups/:name/download  -> 60-second download link
 */
import { Router, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireOwner, AuthenticatedRequest } from '../middleware/auth';
import { createBackup, getBackupDownloadUrl, listBackups } from '../backup';

const router = Router();

// A backup reads every table: at most a few per hour.
const backupNowLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 6, standardHeaders: true, legacyHeaders: false });

router.get('/', requireOwner, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    res.json({ backups: await listBackups() });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Could not list backups.' });
  }
});

router.post('/', requireOwner, backupNowLimiter, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    res.json({ success: true, backup: await createBackup('manual') });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Backup failed.' });
  }
});

router.get('/:name/download', requireOwner, async (req: AuthenticatedRequest, res: Response) => {
  try {
    res.json({ url: await getBackupDownloadUrl(String(req.params.name || '')) });
  } catch (e: any) {
    res.status(400).json({ error: e?.message || 'Could not make a download link.' });
  }
});

export default router;

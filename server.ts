import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import {
  ensureBaseRoles,
  ensureInitialAdminFromEnv,
  formatDbError,
  isDatabaseConfigured,
  isDbConnectivityError,
  setDbDetached,
  setLastStartupDbReason,
} from './server/db.ts';
import { env } from './server/env.ts';
import { attachSession, verifyCsrfOnMutation } from './server/middleware/auth.ts';
import { requestLogger } from './server/middleware/requestLogger.ts';
import { academicYearsRouter } from './server/routes/academicYears.ts';
import { announcementsRouter } from './server/routes/announcements.ts';
import { attendanceRouter } from './server/routes/attendance.ts';
import { authRouter } from './server/routes/auth.ts';
import { dashboardRouter } from './server/routes/dashboard.ts';
import { groupsRouter } from './server/routes/groups.ts';
import {
  createReadinessMiddleware,
  healthRouter,
  setStartupReadiness,
  toSafeHealthReason,
} from './server/routes/health.ts';
import { jobsRouter } from './server/routes/jobs.ts';
import { lessonsRouter } from './server/routes/lessons.ts';
import { messagesRouter } from './server/routes/messages.ts';
import { notificationsRouter } from './server/routes/notifications.ts';
import { periodsRouter } from './server/routes/periods.ts';
import { roomsRouter } from './server/routes/rooms.ts';
import { studentsRouter } from './server/routes/students.ts';
import { subjectsRouter } from './server/routes/subjects.ts';
import { syncOperationsRouter } from './server/routes/syncOperations.ts';
import { teachersRouter } from './server/routes/teachers.ts';
import { timetableRouter } from './server/routes/timetable.ts';
import { usersRouter } from './server/routes/users.ts';
import { excelImportRouter } from './server/routes/excelImport.ts';
import { settingsRouter } from './server/routes/settings.ts';
import { edupageRouter } from './server/routes/edupage.ts';
import { aiRouter } from './server/routes/ai.ts';
import { timeRouter } from './server/routes/time.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer(): Promise<void> {
  const app = express();
  const httpServer = http.createServer(app);

  app.set('trust proxy', env.trustProxyHops);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: false,
    }),
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use(requestLogger);
  app.use('/api', verifyCsrfOnMutation);
  app.use('/api/health', healthRouter);
  app.use('/api', createReadinessMiddleware());
  app.use('/api', attachSession);
  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/academic-years', academicYearsRouter);
  app.use('/api/groups', groupsRouter);
  app.use('/api/subjects', subjectsRouter);
  app.use('/api/teachers', teachersRouter);
  app.use('/api/rooms', roomsRouter);
  app.use('/api/periods', periodsRouter);
  app.use('/api/students', studentsRouter);
  app.use('/api/timetable', timetableRouter);
  app.use('/api/lessons', lessonsRouter);
  app.use('/api/attendance', attendanceRouter);
  app.use('/api/messages', messagesRouter);
  app.use('/api/announcements', announcementsRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/jobs', jobsRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/sync', syncOperationsRouter);
  app.use('/api/excel', excelImportRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/edupage', edupageRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/time', timeRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });

  // Public Digital Asset Links endpoint for Android TWA verification.
  // Registered before express.static (which ignores dotfiles by default) and
  // before any SPA fallback or Vite middleware so it always returns 200 JSON without auth or redirects.
  app.get('/.well-known/assetlinks.json', (_req, res) => {
    const distAssetLinks = path.resolve(__dirname, 'dist', '.well-known', 'assetlinks.json');
    const publicAssetLinks = path.resolve(__dirname, 'public', '.well-known', 'assetlinks.json');
    const filePath = fs.existsSync(distAssetLinks) ? distAssetLinks : publicAssetLinks;

    if (!fs.existsSync(filePath)) {
      res.status(404).type('application/json').send('[]');
      return;
    }

    const content = fs.readFileSync(filePath, 'utf-8');
    res
      .status(200)
      .setHeader('Content-Type', 'application/json')
      .setHeader('Cache-Control', 'public, max-age=3600')
      .send(content);
  });

  if (env.isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (/^\/(api|auth|sync|uploads|downloads|\.well-known)(\/|$)/.test(req.path)) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (isDbConnectivityError(err)) {
      if (!res.headersSent) {
        res.status(503).json({
          error: 'Database unavailable. Check DATABASE_URL credentials and connectivity.',
        });
      }
      return;
    }
    console.error('[Server Error]', formatDbError(err));
    if (res.headersSent) {
      return;
    }
    res.status(500).json({ error: 'Internal server error' });
  });

  httpServer.listen(env.port, '0.0.0.0', () => {
    console.info(`[SchoolHub] Server listening on http://0.0.0.0:${env.port} (${env.nodeEnv})`);
  });

  if (isDatabaseConfigured()) {
    setStartupReadiness('pending', null);
    void (async () => {
      try {
        // R0-A: Automatic schema/DDL migration on server startup is strictly disabled.
        await ensureBaseRoles();
        await ensureInitialAdminFromEnv();
        setLastStartupDbReason(null);
        setStartupReadiness('ready', null);
      } catch (error) {
        const detailed = formatDbError(error);
        const safeReason = toSafeHealthReason(detailed);
        setLastStartupDbReason(safeReason);
        setStartupReadiness('failed', safeReason);
        if (!env.isProduction && isDbConnectivityError(error)) {
          await setDbDetached(true);
          console.info('[SchoolHub] UI Preview Mode active (database connection pending).');
        } else {
          console.warn('[SchoolHub] Startup initialization warning:', detailed);
        }
      }
    })();
  } else {
    setStartupReadiness('failed', 'DATABASE_URL is not configured.');
  }
}

void startServer();

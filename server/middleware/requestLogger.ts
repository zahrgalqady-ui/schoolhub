import type { NextFunction, Request, Response } from 'express';

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const startedAt = performance.now();

  res.on('finish', () => {
    if (!req.originalUrl.startsWith('/api')) {
      return;
    }
    const durationMs = (performance.now() - startedAt).toFixed(1);
    console.info(`[API] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)`);
  });

  next();
}

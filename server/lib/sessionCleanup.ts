import { lt } from 'drizzle-orm';
import type { AppDatabase } from '../db.ts';
import { sessions } from '../schema.ts';

export function startSessionCleanup(
  db: AppDatabase,
  everyMs = 3600000,
): () => void {
  const runCleanup = async (): Promise<void> => {
    try {
      await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[SESSIONS] cleanup failed', message);
    }
  };

  void runCleanup();
  const timer = setInterval(() => {
    void runCleanup();
  }, everyMs);
  timer.unref();

  return () => {
    clearInterval(timer);
  };
}

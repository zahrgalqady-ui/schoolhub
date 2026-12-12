import {
  deleteAllTrackedDbs,
  getActiveDb,
} from '../../core/database/webDb.ts';
import type { IDatabaseAdapter } from '../../core/contracts.ts';

export class WebDatabaseAdapter implements IDatabaseAdapter {
  private ready = false;

  async initialize(): Promise<void> {
    try {
      await getActiveDb().open();
      this.ready = true;
      console.info('[SchoolHub WebDB] Dexie IndexedDB initialized successfully.');
    } catch (error) {
      console.error('[SchoolHub WebDB] Failed to initialize Dexie database:', error);
      throw error;
    }
  }

  isReady(): boolean {
    return this.ready;
  }

  async clearAll(): Promise<void> {
    await deleteAllTrackedDbs();
    this.ready = true;
  }
}

export const webDatabaseAdapter = new WebDatabaseAdapter();

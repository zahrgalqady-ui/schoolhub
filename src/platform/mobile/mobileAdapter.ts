import type { IDatabaseAdapter } from '../../core/contracts.ts';

export class MobileDatabaseAdapter implements IDatabaseAdapter {
  private ready = false;

  async initialize(): Promise<void> {
    // Capacitor SQLite initialization stub for native Android/iOS runtime packaging
    console.info('[SchoolHub MobileDB] Initializing Capacitor SQLite adapter...');
    this.ready = true;
  }

  isReady(): boolean {
    return this.ready;
  }

  async clearAll(): Promise<void> {
    console.info('[SchoolHub MobileDB] Clearing mobile SQLite database...');
  }
}

export const mobileDatabaseAdapter = new MobileDatabaseAdapter();

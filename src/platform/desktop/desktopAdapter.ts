import type { IDatabaseAdapter } from '../../core/contracts.ts';

export class DesktopDatabaseAdapter implements IDatabaseAdapter {
  private ready = false;

  async initialize(): Promise<void> {
    // Tauri 2 SQL plugin initialization stub for macOS desktop runtime packaging
    console.info('[SchoolHub DesktopDB] Initializing Tauri 2 SQL plugin adapter...');
    this.ready = true;
  }

  isReady(): boolean {
    return this.ready;
  }

  async clearAll(): Promise<void> {
    console.info('[SchoolHub DesktopDB] Clearing macOS SQLite database...');
  }
}

export const desktopDatabaseAdapter = new DesktopDatabaseAdapter();

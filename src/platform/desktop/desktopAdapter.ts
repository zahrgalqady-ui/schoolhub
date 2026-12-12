import type { IDatabaseAdapter } from '../../core/contracts.ts';
import {
  ALL_SYNC_TABLES,
  applySqliteMigrations,
  getSqliteDbNameForUser,
  type ISqlDriver,
} from '../../core/database/sqliteSchema.ts';

export class DesktopDatabaseAdapter implements IDatabaseAdapter {
  private ready = false;
  private activeUserId: string | null = null;
  private activeDbName: string | null = null;
  private driver: ISqlDriver | null;

  constructor(driver?: ISqlDriver) {
    this.driver = driver ?? null;
  }

  attachDriver(driver: ISqlDriver): void {
    this.driver = driver;
  }

  async initialize(userId?: string | null): Promise<void> {
    this.activeUserId = userId ?? null;
    this.activeDbName = getSqliteDbNameForUser(this.activeUserId);

    if (this.driver) {
      await this.driver.open(this.activeDbName);
      await applySqliteMigrations(this.driver);
    }

    this.ready = true;
  }

  isReady(): boolean {
    return this.ready;
  }

  getActiveDbName(): string | null {
    return this.activeDbName;
  }

  async switchUser(userId: string | null): Promise<string> {
    if (this.driver && this.ready) {
      await this.driver.close();
    }
    this.ready = false;
    await this.initialize(userId);
    return this.activeDbName!;
  }

  async clearAll(): Promise<void> {
    if (!this.driver) {
      this.ready = true;
      return;
    }
    for (const table of ALL_SYNC_TABLES) {
      await this.driver.execute(`DELETE FROM ${table};`);
    }
    this.ready = true;
  }
}

export const desktopDatabaseAdapter = new DesktopDatabaseAdapter();

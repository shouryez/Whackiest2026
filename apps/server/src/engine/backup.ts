import { env } from "../env";
import { getRepo } from "../repo";
import { SqliteRepo } from "../repo/sqliteRepo";
import { every } from "./scheduler";

/**
 * Backups: a daily snapshot of the SQLite database (the newest 7 are kept), plus one taken right
 * before anything that wipes data (the demo reset). Stored next to the database in <DATA_DIR>/backups.
 */
export function backupNow(label?: string): string | null {
  const repo = getRepo();
  if (!(repo instanceof SqliteRepo)) return null;
  try {
    const file = repo.backup(`${env.DATA_DIR}/backups`, label);
    if (file) console.log(`[backup] saved ${file}`);
    return file;
  } catch (err) {
    console.error("[backup] failed:", (err as Error).message);
    return null;
  }
}

/** Wiping data with the demo reset: allowed on throwaway (in-memory) servers, or when switched on explicitly. */
export function demoResetAllowed(): boolean {
  return env.ALLOW_DEMO_RESET ?? env.DATA_STORE === "memory";
}

export function startBackupJob(): void {
  if (!(getRepo() instanceof SqliteRepo)) return;
  backupNow(`start-${new Date().toISOString().slice(0, 10)}`);
  every("db-backup", 24 * 3600_000, async () => { backupNow(); });
}

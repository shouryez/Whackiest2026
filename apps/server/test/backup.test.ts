import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { env } from "../src/env";
import { demoResetAllowed } from "../src/engine/backup";
import { SqliteRepo } from "../src/repo/sqliteRepo";

/** A wiped database must be recoverable, and the reset button must not work on saved data. */
const dir = mkdtempSync(join(tmpdir(), "kaiseho-backup-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("database backups", () => {
  it("snapshots the database, readable again, keeping only the newest copies", async () => {
    const repo = new SqliteRepo(join(dir, "kaiseho.db"));
    await repo.putFamily({ familyId: "fam_x", name: "Test family", createdAt: new Date().toISOString(), settings: { digestDay: "sun", digestTime: "20:00" } });
    for (const label of ["a", "b", "c", "d"]) repo.backup(join(dir, "backups"), label, 3);
    const files = readdirSync(join(dir, "backups")).sort();
    expect(files).toEqual(["kaiseho-b.db", "kaiseho-c.db", "kaiseho-d.db"]);
    // The copy is a working database with the data in it.
    const restored = new SqliteRepo(join(dir, "backups", "kaiseho-d.db"));
    expect((await restored.getFamily("fam_x"))?.name).toBe("Test family");
    restored.close();
    repo.close();
    expect(existsSync(join(dir, "kaiseho.db"))).toBe(true);
  });
});

describe("the demo reset", () => {
  it("is off on a saved database unless switched on", () => {
    const saved = { store: env.DATA_STORE, allow: env.ALLOW_DEMO_RESET };
    const e = env as { DATA_STORE: string; ALLOW_DEMO_RESET?: boolean };
    try {
      e.DATA_STORE = "sqlite"; e.ALLOW_DEMO_RESET = undefined;
      expect(demoResetAllowed()).toBe(false);
      e.ALLOW_DEMO_RESET = true;
      expect(demoResetAllowed()).toBe(true);
      e.DATA_STORE = "memory"; e.ALLOW_DEMO_RESET = undefined;
      expect(demoResetAllowed()).toBe(true);
    } finally {
      e.DATA_STORE = saved.store; e.ALLOW_DEMO_RESET = saved.allow;
    }
  });
});

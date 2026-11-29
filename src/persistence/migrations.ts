import type { DatabaseSync } from "node:sqlite";
const migrations = [
  {
    version: 1,
    sql: `CREATE TABLE drafts(id TEXT PRIMARY KEY, body TEXT NOT NULL);
 CREATE TABLE revisions(id TEXT, revision INTEGER, body TEXT NOT NULL, PRIMARY KEY(id,revision));
 CREATE TABLE audit(seq INTEGER PRIMARY KEY, at TEXT, draft_id TEXT, event TEXT, actor TEXT);`,
  },
  {
    version: 2,
    sql: `ALTER TABLE audit ADD COLUMN revision INTEGER;
  ALTER TABLE audit ADD COLUMN details TEXT;`,
  },
];
export const migrate = (db: DatabaseSync): void => {
  db.exec("CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY)");
  db.exec("BEGIN IMMEDIATE");
  try {
    const latest = Number(
      db.prepare("SELECT MAX(version) AS version FROM migrations").get()
        ?.version ?? 0,
    );
    if (latest > migrations.length)
      throw new Error("Database schema is newer than this application.");
    for (const migration of migrations) {
      if (migration.version <= latest) continue;
      db.exec(migration.sql);
      db.prepare("INSERT INTO migrations(version) VALUES(?)").run(
        migration.version,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

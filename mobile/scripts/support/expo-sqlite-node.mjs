// Runs src/data/sqliteRepo.js under Node by mapping expo-sqlite's sync API onto
// node:sqlite. Test-only.
import { DatabaseSync } from "node:sqlite";

export function openDatabaseSync(name) {
  // An absolute path opens a real file (to test upgrading an old database); anything else is in memory.
  const db = new DatabaseSync(typeof name === "string" && name.startsWith("/") ? name : ":memory:");
  return {
    execSync: (sql) => db.exec(sql.replace(/PRAGMA journal_mode = WAL;/, "")),
    runSync: (sql, params = []) => {
      const result = db.prepare(sql).run(...params);
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    },
    getAllSync: (sql, params = []) => db.prepare(sql).all(...params).map((row) => ({ ...row })),
    getFirstSync: (sql, params = []) => {
      const row = db.prepare(sql).get(...params);
      return row ? { ...row } : null;
    },
    withTransactionSync: (work) => {
      db.exec("BEGIN");
      try {
        work();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_0005_PATH = path.resolve(__dirname, '..', 'migrations', '0005_recipe_detail_json.sql');
const MIGRATION_0006_PATH = path.resolve(__dirname, '..', 'migrations', '0006_auth_rbac_admin.sql');

/**
 * 檢查本地 SQLite 複本是否已套用最新 migration（0005 detail_json 與 0006 auth/rbac/admin），
 * 若尚未套用則自動執行。僅用於暫存測試資料庫複本，絕不修改原始檔案。
 */
export function ensureLocalAuthMigration(sqlite: DatabaseSync): boolean {
  let applied = false;
  const recipeCols = sqlite.prepare('PRAGMA table_info(recipes)').all() as Array<{ name: string }>;
  if (!recipeCols.some((c) => c.name === 'detail_json')) {
    sqlite.exec(fs.readFileSync(MIGRATION_0005_PATH, 'utf8'));
    applied = true;
  }

  const userCols = sqlite.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'status')) {
    sqlite.exec(fs.readFileSync(MIGRATION_0006_PATH, 'utf8'));
    applied = true;
  }

  return applied;
}

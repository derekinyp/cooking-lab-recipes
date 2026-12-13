-- 分級門禁、超級管理員後台、Google 登入與註冊邀請碼結構升級
-- 不重建 users 表，確保既有使用者與家庭群組資料完整保留：
--   - 既有使用者 status 預設 'active'、role 正規化為 'user'（執行期再依 SUPER_ADMIN_EMAIL 升級 super_admin）
--   - Google 單獨登入帳號 password_hash 存空字串 ''（verifyPassword 對空字串一律回傳 false）

ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN google_sub TEXT;
ALTER TABLE users ADD COLUMN approved_at TEXT;
ALTER TABLE users ADD COLUMN approved_by TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users (LOWER(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub_unique ON users (google_sub) WHERE google_sub IS NOT NULL;

UPDATE users SET role = 'user' WHERE role NOT IN ('super_admin');

CREATE TABLE IF NOT EXISTS site_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO site_settings (key, value, updated_at)
VALUES ('registration_enabled', '1', '2026-12-13T00:00:00.000Z');

CREATE TABLE IF NOT EXISTS registration_invites (
  code TEXT PRIMARY KEY,
  max_uses INTEGER NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  revoked_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  note TEXT
);

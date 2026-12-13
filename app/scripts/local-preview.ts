/**
 * 本地免 Wrangler 預覽伺服器（使用 Node 22 內建 http + node:sqlite），
 * 方便還沒設定 Cloudflare D1 帳號前先在本機完整體驗動態網站！
 * 用法：PORT=8787 SUPER_ADMIN_EMAIL=admin@example.com node --experimental-strip-types app/scripts/local-preview.ts
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { handleRequest } from '../src/index.ts';
import type { D1Database, D1PreparedStatement, Env } from '../src/types.ts';
import { ensureLocalAuthMigration } from './migrate-local.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const DEFAULT_SRC_DB = path.join(APP_DIR, '.sync-cache', 'test.sqlite');
const PORT = Number(process.env.PORT || 8787);

// 若未指定 LOCAL_SQLITE_DB，自動複製 test.sqlite 到暫存檔，絕不修改原始 test.sqlite
let dbPath = process.env.LOCAL_SQLITE_DB || '';
let tmpDirCreated: string | null = null;
if (!dbPath) {
  tmpDirCreated = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-preview-'));
  dbPath = path.join(tmpDirCreated, 'preview.sqlite');
  fs.copyFileSync(DEFAULT_SRC_DB, dbPath);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function createSqliteD1(sqlite: DatabaseSync): D1Database {
  function makeStmt(query: string, bound: unknown[] = []): D1PreparedStatement {
    return {
      bind(...values: unknown[]) {
        return makeStmt(query, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const row = sqlite.prepare(query).get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (colName ? row[colName] : row) as T;
      },
      async all<T = Record<string, unknown>>() {
        const results = sqlite.prepare(query).all(...(bound as never[])) as T[];
        return { success: true, results };
      },
      async run() {
        const info = sqlite.prepare(query).run(...(bound as never[])) as { changes?: number | bigint };
        return { success: true, meta: { changes: Number(info?.changes ?? 0) } };
      },
    };
  }
  return {
    prepare: (q) => makeStmt(q),
    async batch<T = Record<string, unknown>>(stmts: D1PreparedStatement[]) {
      const out: Array<{ success: boolean; results: T[] }> = [];
      sqlite.exec('BEGIN');
      try {
        for (const s of stmts) {
          await s.run();
          out.push({ success: true, results: [] });
        }
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
      return out;
    },
    async exec(q) {
      sqlite.exec(q);
    },
  };
}

const sqlite = new DatabaseSync(dbPath);
ensureLocalAuthMigration(sqlite);

const env: Env = {
  DB: createSqliteD1(sqlite),
  SUPER_ADMIN_EMAIL: process.env.SUPER_ADMIN_EMAIL || '',
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || '',
  GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI || '',
  REQUIRE_LOGIN: process.env.REQUIRE_LOGIN || 'false',
  ASSETS: {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      let full = path.resolve(PUBLIC_DIR, rel);
      if (full.startsWith(PUBLIC_DIR) && fs.existsSync(full) && fs.statSync(full).isDirectory()) {
        full = path.join(full, 'index.html');
      }
      if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        return new Response('Not Found', { status: 404 });
      }
      const ext = path.extname(full).toLowerCase();
      return new Response(fs.readFileSync(full), {
        status: 200,
        headers: { 'content-type': MIME[ext] || 'application/octet-stream' },
      });
    },
  },
};

const server = http.createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length && req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.concat(chunks) : undefined;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    }
    const url = `http://localhost:${PORT}${req.url || '/'}`;
    const webRes = await handleRequest(new Request(url, { method: req.method, headers, body }), env);
    res.statusCode = webRes.status;
    const setCookies = typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
    webRes.headers.forEach((v, k) => {
      if (k.toLowerCase() !== 'set-cookie') res.setHeader(k, v);
    });
    if (setCookies.length) {
      res.setHeader('set-cookie', setCookies);
    }
    const buf = Buffer.from(await webRes.arrayBuffer());
    res.end(buf);
  } catch (err) {
    res.statusCode = 500;
    res.end(String(err));
  }
});

function cleanup() {
  try {
    sqlite.close();
  } catch {}
  if (tmpDirCreated) {
    try {
      fs.rmSync(tmpDirCreated, { recursive: true, force: true });
    } catch {}
  }
}

process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});

server.listen(PORT, () => {
  console.log(`[local-preview] 振達廚房動態版已啟動於 http://localhost:${PORT} (DB: ${dbPath})`);
});

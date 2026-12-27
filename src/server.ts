/**
 * LLM Gateway - Bun Server 入口
 */

import app from './index';
import { startPerfMonitor } from './perf-monitor';
import { runAutoModelSync } from './config';
import { warmModelCatalogFromDb } from './model-catalog';
import { fetchModelsDevData } from './model-catalog';
import { saveCatalogToDb } from './catalog-db';
import { initializeTokenEstimator } from './token-estimator';
import { runMigrations, type MigrationStatus } from './db/migrate';
import { getDatabaseUrl, getDbDriver, getSqliteFilePath } from './db/config';
import postgres from 'postgres';
import { createCorsPreflightResponse, withCorsHeaders } from './cors';
import { warmGatewayCorsSettings } from './gateway-cors';
import { getRequestDetailStorageSettings } from './gateway-request-detail-storage';
import { backfillMissingRequestCosts } from './console-store';

const stubEnv = {
  LLM_STATUS: {
    writeDataPoint: () => {},
  },
};

const PORT = parseInt(process.env.PORT || '3300');
const IDLE_TIMEOUT_SECONDS = Number.parseInt(process.env.BUN_SERVER_IDLE_TIMEOUT_SECONDS || '0', 10);

// 初始化 token 估算器（WASM tiktoken 一次性初始化）
initializeTokenEstimator();

// 1. 执行数据库迁移（不阻断服务启动，失败时记录状态）
let migrationStatus: MigrationStatus = { state: 'success' };
try {
  migrationStatus = await runMigrations();
} catch (error: any) {
  migrationStatus = { state: 'failed', error: error?.message ?? String(error) };
  console.error('[DB] Migration failed:', error);
}

// 2. 从 DB 预热 catalog、CORS 与存储策略缓存（带保护，数据库不可用时优雅降级）
let dbCatalogFresh = false;
if (migrationStatus.state === 'success' || migrationStatus.state === 'skipped') {
  try {
    dbCatalogFresh = await warmModelCatalogFromDb();
  } catch (error) {
    console.warn('[catalog] Failed to warm from DB:', error);
    dbCatalogFresh = false;
  }
  await Promise.all([
    warmGatewayCorsSettings().catch((error) => {
      console.warn('[cors] Failed to warm settings from DB:', error);
    }),
    getRequestDetailStorageSettings().catch((error) => {
      console.warn('[storage] Failed to warm settings from DB:', error);
    }),
  ]);
}

function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

const degradedHtmlTemplate = await Bun.file(`${import.meta.dir}/degraded.html`).text();

function showMigrationGuide(status: Extract<MigrationStatus, { state: 'failed' }>): Response {
  const html = degradedHtmlTemplate.replace('{{ERROR}}', escapeHtml(status.error));
  return new Response(html, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

async function resetDatabaseSqlite(): Promise<{ success: boolean; message?: string; error?: string }> {
  const databaseUrl = getDatabaseUrl();
  try {
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    const db = new Database(getSqliteFilePath(databaseUrl), { create: true });
    try {
      db.exec('PRAGMA foreign_keys = OFF;');
      const tables = db
        .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[];
      for (const { name } of tables) {
        db.exec(`DROP TABLE IF EXISTS "${name}"`);
        console.log(`[DB] Dropped table: ${name}`);
      }
    } finally {
      db.close();
    }

    // 重新执行迁移（强制重新执行，不走缓存）
    const result = await runMigrations(undefined, true);
    if (result.state === 'success') {
      return { success: true, message: '数据库已重置并重新迁移' };
    }
    return { success: false, error: result.state === 'failed' ? result.error : '迁移失败' };
  } catch (err: any) {
    return { success: false, error: err?.message ?? String(err) };
  }
}

async function resetDatabase(): Promise<{ success: boolean; message?: string; error?: string }> {
  if (getDbDriver() === 'sqlite') {
    return resetDatabaseSqlite();
  }

  const databaseUrl = getDatabaseUrl();
  const sql = postgres(databaseUrl, { max: 1, prepare: false });

  try {
    // 获取所有用户表（排除 drizzle 系统表）
    const tables = await sql`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
      AND tablename NOT LIKE 'pg_%'
      AND tablename NOT LIKE 'sql_%'
    `;

    // 删除所有表
    for (const row of tables) {
      const tableName = (row as any).tablename;
      await sql.unsafe(`DROP TABLE IF EXISTS "${tableName}" CASCADE`);
      console.log(`[DB] Dropped table: ${tableName}`);
    }

    // 删除 drizzle schema 和迁移记录
    await sql`DROP SCHEMA IF EXISTS "drizzle" CASCADE`;
    console.log('[DB] Dropped drizzle schema');

    await sql.end();

    // 重新执行迁移（强制重新执行，不走缓存）
    const result = await runMigrations(undefined, true);
    if (result.state === 'success') {
      return { success: true, message: '数据库已重置并重新迁移' };
    }
    return { success: false, error: result.state === 'failed' ? result.error : '迁移失败' };
  } catch (err: any) {
    await sql.end().catch(() => {});
    return { success: false, error: err?.message ?? String(err) };
  }
}

Bun.serve({
  port: PORT,
  idleTimeout: Number.isFinite(IDLE_TIMEOUT_SECONDS) && IDLE_TIMEOUT_SECONDS >= 0 ? IDLE_TIMEOUT_SECONDS : 0,
  fetch: async (req) => {
    const url = new URL(req.url);

    if (req.method === 'OPTIONS') {
      return createCorsPreflightResponse(req);
    }

    // 健康检查端点
    if (url.pathname === '/health') {
      const isHealthy = migrationStatus.state === 'success' || migrationStatus.state === 'skipped';
      return withCorsHeaders(Response.json({
        status: isHealthy ? 'ok' : 'degraded',
        database: migrationStatus,
      }, { status: isHealthy ? 200 : 503 }), req);
    }

    // 迁移失败时根路径显示指引页
    if (url.pathname === '/' && migrationStatus.state === 'failed') {
      return withCorsHeaders(showMigrationGuide(migrationStatus as Extract<MigrationStatus, { state: 'failed' }>), req);
    }

    // 数据库重置 API（仅在降级模式下可用）
    if (url.pathname === '/api/db/reset' && req.method === 'POST') {
      if (migrationStatus.state !== 'failed') {
        return withCorsHeaders(Response.json({ error: '数据库状态正常，无需重置' }, { status: 400 }), req);
      }
      const result = await resetDatabase();
      if (result.success) {
        // 更新迁移状态
        migrationStatus = { state: 'success' };
        return withCorsHeaders(Response.json({ message: result.message }), req);
      }
      return withCorsHeaders(Response.json({ error: result.error }, { status: 500 }), req);
    }

    return withCorsHeaders(await app.fetch(req, stubEnv as any), req);
  },
});

console.log(`LLM Gateway running on :${PORT} (idleTimeout=${Number.isFinite(IDLE_TIMEOUT_SECONDS) && IDLE_TIMEOUT_SECONDS >= 0 ? IDLE_TIMEOUT_SECONDS : 0}s)`);

startPerfMonitor();

// 每 24h 自动同步开启了「自动同步上游模型」的渠道模型列表
const AUTO_MODEL_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
if (migrationStatus.state === 'success' || migrationStatus.state === 'skipped') {
  setInterval(() => {
    runAutoModelSync()
      .then(({ synced, failed }) => {
        if (synced > 0 || failed > 0) {
          console.log(`[auto-sync] 定时任务完成：成功 ${synced} 个，失败 ${failed} 个`);
        }
      })
      .catch((error) => {
        console.warn('[auto-sync] 定时任务异常:', error instanceof Error ? error.message : error);
      });
  }, AUTO_MODEL_SYNC_INTERVAL_MS);
}

// 并行从 models.dev 刷新 catalog（不阻塞启动，DB 缓存过期时才需要），并在就绪后回填历史请求成本快照。
const runStartupCostBackfill = () => {
  backfillMissingRequestCosts()
    .then(({ updated }) => {
      if (updated > 0) {
        console.log(`[pricing] Backfilled persisted costs for ${updated} historical requests`);
      }
    })
    .catch((error) => {
      console.warn('[pricing] Historical cost backfill failed:', error instanceof Error ? error.message : error);
    });
};

if (migrationStatus.state === 'success' || migrationStatus.state === 'skipped') {
  if (!dbCatalogFresh) {
    fetchModelsDevData()
      .then((result) => {
        if (result) {
          const now = Date.now();
          saveCatalogToDb(result.contextMap, result.pricingMap, result.reasoningMap, now).catch(() => {});
          console.log(`[catalog] Background refresh: ${result.contextMap.size} context + ${result.pricingMap.size} pricing + ${result.reasoningMap.size} reasoning entries saved`);
        }
      })
      .catch(() => {})
      .finally(runStartupCostBackfill);
  } else {
    runStartupCostBackfill();
  }
}

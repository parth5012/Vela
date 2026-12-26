import type { SQLJsDatabase } from 'drizzle-orm/sql-js';
import * as schema from './schema';
import migrations from './migrations/migrations';

let drizzleFn: any = null;
function getDrizzle() {
  if (!drizzleFn) {
    drizzleFn = require('drizzle-orm/sql-js').drizzle;
  }
  return drizzleFn;
}

export { isE2E } from '../utils/e2eConfig';

let SQLModule: any = null;
let rawDbInstance: any = null;
let drizzleDbInstance: SQLJsDatabase<typeof schema> | null = null;
let isMigrated = false;

const STORAGE_KEY = 'vela-e2e-sqljs-db';
let persistEnabled = false;

function canUseLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function persistDatabase(): void {
  if (!persistEnabled || !rawDbInstance || !canUseLocalStorage()) return;
  try {
    const bytes: Uint8Array = rawDbInstance.export();
    localStorage.setItem(STORAGE_KEY, bytesToBase64(bytes));
  } catch {
    // Persisting is best-effort; an active transaction or storage quota failure must not break queries.
  }
}

function loadPersistedDatabase(SQL: any): any | null {
  if (!canUseLocalStorage()) return null;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return null;
    const db = new SQL.Database(base64ToBytes(stored));
    const hasDrizzleMigrationsTable = db.exec(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'"
    );
    if (!hasDrizzleMigrationsTable.length || !hasDrizzleMigrationsTable[0].values.length) {
      db.close();
      return null;
    }
    return db;
  } catch {
    return null;
  }
}

function wrapDatabaseForPersistence(db: any): void {
  const originalRun = db.run.bind(db);
  const originalExec = db.exec.bind(db);
  const originalPrepare = db.prepare.bind(db);

  db.run = (...args: any[]) => {
    const result = originalRun(...args);
    persistDatabase();
    return result;
  };
  db.exec = (...args: any[]) => {
    const result = originalExec(...args);
    persistDatabase();
    return result;
  };
  db.prepare = (...args: any[]) => {
    const stmt = originalPrepare(...args);
    if (!stmt) return stmt;
    let dirty = false;
    const originalStmtRun = stmt.run.bind(stmt);
    const originalFree = stmt.free.bind(stmt);
    stmt.run = (...runArgs: any[]) => {
      const result = originalStmtRun(...runArgs);
      dirty = true;
      return result;
    };
    stmt.free = () => {
      const result = originalFree();
      if (dirty) persistDatabase();
      return result;
    };
    return stmt;
  };
  db.execSync = function (sql: string) {
    return db.exec(sql);
  };
}

export function getE2EDb(): SQLJsDatabase<typeof schema> | null {
  return drizzleDbInstance;
}

export function getE2ERawDb(): any {
  return rawDbInstance;
}

export async function getSqlModule(): Promise<any> {
  if (SQLModule) return SQLModule;
  if (typeof globalThis !== 'undefined' && typeof require !== 'undefined') {
    try {
      const util = require('util');
      if (util.TextDecoder && (!globalThis.TextDecoder || (globalThis.TextDecoder as any).name !== 'TextDecoder')) {
        globalThis.TextDecoder = util.TextDecoder;
        globalThis.TextEncoder = util.TextEncoder;
      }
    } catch {
      // ignore in environments without util
    }
  }
  const initSqlJs = require('sql.js');
  const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);
  const config: Record<string, any> = {};
  if (isNode) {
    try {
      const path = require('path');
      config.locateFile = (file: string) => path.join(path.dirname(require.resolve('sql.js')), file);
    } catch {
      // ignore in environments where path/require fails
    }
  } else {
    config.locateFile = (file: string) => `/${file}`;
  }
  SQLModule = await initSqlJs(config);
  return SQLModule;
}

export function applyMigrationsToSqlJs(db: any): void {
  // Ensure __drizzle_migrations table exists for migration tracking
  db.run('CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (id INTEGER PRIMARY KEY AUTOINCREMENT, hash text NOT NULL, created_at numeric);');

  const { journal, migrations: migrationBundle } = migrations;
  for (const entry of journal.entries) {
    const key = `m${entry.idx.toString().padStart(4, '0')}`;
    const rawSql = (migrationBundle as Record<string, string>)[key];
    if (!rawSql) continue;

    const statements = rawSql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (let stmt of statements) {
      // sql.js does not include SQLite FTS5 extension by default; skip virtual table statements
      if (stmt.includes('messages_fts')) continue;
      // In 0001_violet_sentinel.sql, tasks.updated_at was created NOT NULL without default,
      // but app code and Drizzle schema omit updated_at on insert. Provide default 0.
      if (stmt.includes('`tasks`') && stmt.includes('`updated_at` integer NOT NULL')) {
        stmt = stmt.replace('`updated_at` integer NOT NULL', '`updated_at` integer DEFAULT 0');
      }
      db.run(stmt);
    }

    db.run('INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?);', [entry.tag || 'hash', entry.when]);
  }
}

export async function initE2EDatabase(): Promise<SQLJsDatabase<typeof schema>> {
  if (drizzleDbInstance && isMigrated) {
    return drizzleDbInstance;
  }

  const SQL = await getSqlModule();
  if (!rawDbInstance) {
    const hydrated = isMigrated ? null : loadPersistedDatabase(SQL);
    if (hydrated) {
      rawDbInstance = hydrated;
      isMigrated = true;
    } else {
      try {
        rawDbInstance = new SQL.Database();
      } catch (err: any) {
        console.error('SQL.Database creation error details:', err?.message, err?.code, err?.errcode, err);
        throw err;
      }
    }
    wrapDatabaseForPersistence(rawDbInstance);
  }

  if (!isMigrated) {
    persistEnabled = false;
    applyMigrationsToSqlJs(rawDbInstance);
    rawDbInstance.execSync('PRAGMA foreign_keys = ON;');
    isMigrated = true;
    persistEnabled = true;
    persistDatabase();
  } else {
    persistEnabled = true;
  }

  drizzleDbInstance = getDrizzle()(rawDbInstance, { schema });
  return drizzleDbInstance!;
}

export async function resetE2EDatabase(): Promise<void> {
  const SQL = await getSqlModule();
  if (rawDbInstance && typeof rawDbInstance.close === 'function') {
    try {
      rawDbInstance.close();
    } catch {
      // ignore close errors on teardown
    }
  }

  try {
    if (canUseLocalStorage()) localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage access failures
  }

  persistEnabled = false;
  rawDbInstance = new SQL.Database();
  wrapDatabaseForPersistence(rawDbInstance);
  applyMigrationsToSqlJs(rawDbInstance);
  rawDbInstance.execSync('PRAGMA foreign_keys = ON;');
  isMigrated = true;
  persistEnabled = true;
  persistDatabase();
  drizzleDbInstance = getDrizzle()(rawDbInstance, { schema });
}

import { Platform } from 'react-native';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import { openDatabaseSync } from 'expo-sqlite';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';
import migrations from './migrations/migrations';
import * as schema from './schema';
import {
  isE2E,
  initE2EDatabase,
  resetE2EDatabase,
  getE2EDb,
  getE2ERawDb,
} from './e2eAdapter';
import { isE2EEnabled } from '../utils/e2eConfig';
import { record } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import { nowMs } from '../utils/monotonicClock';

export { isE2E, resetE2EDatabase };

const DATABASE_NAME = 'vela.db';

let expoDbInstance: any = null;
let dbInstance: any = null;
let nativeDbAttempted = false;

export function configurePragmas(sqliteDb: any): void {
  if (sqliteDb && typeof sqliteDb.execSync === 'function') {
    sqliteDb.execSync('PRAGMA journal_mode = WAL;');
    sqliteDb.execSync('PRAGMA busy_timeout = 5000;');
    sqliteDb.execSync('PRAGMA synchronous = NORMAL;');
    sqliteDb.execSync('PRAGMA foreign_keys = ON;');
  }
}

function ensureNativeDb(): void {
  if (expoDbInstance || nativeDbAttempted) return;
  if (Platform.OS === 'web') return;
  nativeDbAttempted = true;
  try {
    expoDbInstance = openDatabaseSync(DATABASE_NAME);
    configurePragmas(expoDbInstance);
    dbInstance = drizzle(expoDbInstance, { schema });
  } catch (error) {
    if (!isE2E) {
      console.warn('[Database] Failed to open expo-sqlite database (likely in test or non-native environment).');
    }
  }
}

export function sanitizeMigrationSql(sql: string): string {
  return sql
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .join('--> statement-breakpoint\n');
}

const sanitizedMigrationsCache = new WeakMap<typeof migrations, typeof migrations>();

export function getSanitizedMigrations(rawMigrations: typeof migrations): typeof migrations {
  const cached = sanitizedMigrationsCache.get(rawMigrations);
  if (cached) {
    return cached;
  }
  const sanitizedBundle: Record<string, string> = {};
  for (const [key, sql] of Object.entries(rawMigrations.migrations)) {
    sanitizedBundle[key] = typeof sql === 'string' ? sanitizeMigrationSql(sql) : sql;
  }
  const result = {
    ...rawMigrations,
    migrations: sanitizedBundle as typeof rawMigrations.migrations,
  };
  sanitizedMigrationsCache.set(rawMigrations, result);
  return result;
}

let initPromise: Promise<void> | null = null;

export function _resetInitPromiseForTest(): void {
  initPromise = null;
}

export function initializeDatabase(): Promise<void> {
  ensureNativeDb();
  const isE2EActive = isE2E || isE2EEnabled();
  if (isE2EActive && !expoDbInstance) {
    if (initPromise) {
      return initPromise;
    }
    initPromise = (async () => {
      const startAt = nowMs();
      await initE2EDatabase();
      record(METRIC_NAMES.STORAGE_MIGRATION_DURATION_MS, Math.max(0, nowMs() - startAt));
    })().catch((error) => {
      initPromise = null;
      throw error;
    });
    return initPromise;
  }

  if (!dbInstance) {
    console.warn('[Database] Database client not initialized, skipping migrations.');
    return Promise.resolve();
  }

  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    const startAt = nowMs();
    try {
      const sanitized = getSanitizedMigrations(migrations);
      await migrate(dbInstance, sanitized);
      record(METRIC_NAMES.STORAGE_MIGRATION_DURATION_MS, Math.max(0, nowMs() - startAt));
      console.log('[Database] Migrations applied successfully.');
    } catch (error) {
      console.error('[Database] Migration error:', error);
      initPromise = null;
      throw error;
    }
  })();

  return initPromise;
}

function createDbProxy(resolveTarget: () => any): any {
  return new Proxy({}, {
    get(_target, prop) {
      const target = resolveTarget();
      if (!target) return undefined;
      const val = target[prop];
      if (typeof val === 'function' && !(val as { _isMockFunction?: boolean })._isMockFunction) {
        return val.bind(target);
      }
      return val;
    },
    set(_target, prop, value) {
      const target = resolveTarget();
      if (!target) return false;
      target[prop] = value;
      return true;
    },
    deleteProperty(_target, prop) {
      const target = resolveTarget();
      if (!target) return false;
      return delete target[prop];
    },
    has(_target, prop) {
      const target = resolveTarget();
      return target ? prop in target : false;
    },
  });
}

// When in E2E web mode, export proxy objects that dynamically resolve to the E2E sql.js engine
const dbProxy: any = createDbProxy(() => {
  ensureNativeDb();
  return dbInstance ?? getE2EDb();
});

const expoDbProxy: any = createDbProxy(() => {
  ensureNativeDb();
  return expoDbInstance ?? getE2ERawDb();
});

export const expoDb = expoDbProxy;
export const db = dbProxy;
export default dbProxy;

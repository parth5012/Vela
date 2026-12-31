jest.mock('expo-sqlite', () => ({
  openDatabaseSync: jest.fn(() => ({
    execSync: jest.fn(),
  })),
}));

jest.mock('drizzle-orm/expo-sqlite', () => ({
  drizzle: jest.fn(() => ({
    query: {},
  })),
}));

jest.mock('drizzle-orm/expo-sqlite/migrator', () => ({
  migrate: jest.fn(async () => Promise.resolve()),
}));

import { reset as resetMetrics, snapshot as metricSnapshot } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import { threads, messages, operationLog, tasks, taskRuns, messageVectors } from '../db/schema';
import db, {
  initializeDatabase,
  sanitizeMigrationSql,
  getSanitizedMigrations,
  getLatestMigrationStamp,
  isEmptySqliteDatabase,
  tryBootstrapEmptyDatabase,
  _resetInitPromiseForTest,
} from '../db/client';
import migrations from '../db/migrations/migrations';
import { applyMigrations, migrationKeys, migrationTags } from './helpers/sqliteMigrations';

describe('Database client schema', () => {
  it('should define correct tables schema', () => {
    expect(threads).toBeDefined();
    expect(messages).toBeDefined();
    expect(operationLog).toBeDefined();
    expect(tasks).toBeDefined();
    expect(taskRuns).toBeDefined();
  });

  it('should have correct columns defined in threads table', () => {
    expect(threads.id).toBeDefined();
    expect(threads.title).toBeDefined();
    expect(threads.agent).toBeDefined();
    expect(threads.updated_at).toBeDefined();
    expect(threads.is_pinned).toBeDefined();
  });

  it('should have correct columns defined in messages table', () => {
    expect(messages.id).toBeDefined();
    expect(messages.conversation_id).toBeDefined();
    expect(messages.role).toBeDefined();
    expect(messages.content).toBeDefined();
    expect(messages.provider).toBeDefined();
    expect(messages.created_at).toBeDefined();
    expect(messages.pending).toBeDefined();
    expect(messages.server_id).toBeDefined();
  });

  it('should default pending to false and allow nullable server_id', () => {
    // Drizzle column builders expose default/sqlType metadata; assert defaults.
    expect(messages.pending.default).toBe(false);
    expect(messages.server_id.notNull).toBe(false);
    expect(messages.pending.notNull).toBe(true);
  });

  it('should have correct columns defined in operationLog table', () => {
    expect(operationLog.id).toBeDefined();
    expect(operationLog.type).toBeDefined();
    expect(operationLog.conversation_id).toBeDefined();
    expect(operationLog.payload).toBeDefined();
    expect(operationLog.created_at).toBeDefined();
  });

  it('should compile and export initializeDatabase', () => {
    expect(initializeDatabase).toBeDefined();
  });

  it('should execute migrations when initializeDatabase is called', async () => {
    _resetInitPromiseForTest();
    const { migrate } = require('drizzle-orm/expo-sqlite/migrator');
    await initializeDatabase();
    expect(migrate).toHaveBeenCalled();
  });

  it('deduplicates concurrent initializeDatabase calls with a singleton promise', async () => {
    _resetInitPromiseForTest();
    const p1 = initializeDatabase();
    const p2 = initializeDatabase();
    expect(p1).toBe(p2);
    await p1;
  });

  it('records STORAGE_MIGRATION_DURATION_MS when initializeDatabase runs', async () => {
    resetMetrics();
    _resetInitPromiseForTest();
    await initializeDatabase();

    const snap = metricSnapshot();
    expect(snap.stats[METRIC_NAMES.STORAGE_MIGRATION_DURATION_MS]).toMatchObject({ count: 1 });
  });
});

describe('migration parsing and safety', () => {
  it('strips trailing breakpoints and blank statements from SQL', () => {
    const raw = 'ALTER TABLE `tasks` ADD `connection_mode` text;\r\n--> statement-breakpoint\r\n';
    const cleaned = sanitizeMigrationSql(raw);
    expect(cleaned).toBe('ALTER TABLE `tasks` ADD `connection_mode` text;');
    expect(cleaned.split('--> statement-breakpoint')).toHaveLength(1);
  });

  it('preserves multiple valid statements when separated by breakpoints', () => {
    const raw = 'CREATE TABLE `a` (id text);\n--> statement-breakpoint\nCREATE TABLE `b` (id text);\n--> statement-breakpoint\n';
    const cleaned = sanitizeMigrationSql(raw);
    const parts = cleaned.split('--> statement-breakpoint');
    expect(parts).toHaveLength(2);
    expect(parts[0].trim()).toBe('CREATE TABLE `a` (id text);');
    expect(parts[1].trim()).toBe('CREATE TABLE `b` (id text);');
  });

  it('sanitizes every migration in the bundle without leaving empty queries', () => {
    const sanitized = getSanitizedMigrations(migrations);
    for (const [key, sql] of Object.entries(sanitized.migrations)) {
      const parts = sql.split('--> statement-breakpoint');
      for (const part of parts) {
        expect(part.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('verifies all shipped migration SQL files have no empty statements', () => {
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(__dirname, '../db/migrations');
    const files = fs.readdirSync(dir).filter((f: string) => f.endsWith('.sql'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(dir, file), 'utf8');
      const parts = content.split('--> statement-breakpoint');
      const empties = parts.filter((p: string) => p.trim().length === 0);
      expect(empties).toHaveLength(0);
    }
  });
});

describe('message_vectors schema (#299)', () => {
  it('defines the side table for per-message vectors', () => {
    expect(messageVectors).toBeDefined();
    expect(messageVectors.message_id).toBeDefined();
    expect(messageVectors.embedding).toBeDefined();
    expect(messageVectors.model).toBeDefined();
    expect(messageVectors.created_at).toBeDefined();
  });

  it('keys vectors by message id with provenance columns', () => {
    expect(messageVectors.message_id.primary).toBe(true);
    expect(messageVectors.message_id.notNull).toBe(true);
    expect(messageVectors.embedding.notNull).toBe(true);
    expect(messageVectors.model.notNull).toBe(true);
    expect(messageVectors.created_at.notNull).toBe(true);
  });

  it('registers migrations through 0011 in the drizzle bundle and journal', () => {
    const keys = migrationKeys();
    expect(keys).toContain('m0005');
    expect(keys).toContain('m0006');
    expect(keys).toContain('m0007');
    expect(keys).toContain('m0008');
    expect(keys).toContain('m0009');
    expect(keys).toContain('m0010');
    expect(keys).toContain('m0011');
    expect(keys[keys.length - 1]).toBe('m0011');

    const tags = migrationTags();
    expect(tags[tags.length - 1]).toMatch(/^0011_/);
  });

  it('creates message_vectors in the 0005 migration SQL', () => {
    const sql = (require('../db/migrations/migrations').default.migrations.m0005 as string) || '';
    expect(sql).toContain('CREATE TABLE `message_vectors`');
    expect(sql).toContain('REFERENCES `messages`');
    expect(sql).toMatch(/ON DELETE cascade/i);
  });

  it('adds active_skill to threads in the 0006 migration SQL', () => {
    const sql = (require('../db/migrations/migrations').default.migrations.m0006 as string) || '';
    expect(sql).toContain('ALTER TABLE `threads` ADD `active_skill`');
  });

  it('adds connection_mode to tasks in the 0008 migration SQL', () => {
    const sql = (require('../db/migrations/migrations').default.migrations.m0008 as string) || '';
    expect(sql).toContain('ALTER TABLE `tasks` ADD `connection_mode`');
  });
});

describe('migrations apply to a real SQLite database (#299)', () => {
  it('applies 0000..0005 in order and cascades vector rows when a message is deleted', () => {
    const { DatabaseSync } = require('node:sqlite');
    const sqlite = new DatabaseSync(':memory:');
    // expo-sqlite enables foreign keys by default; mirror that here so the
    // cascade declared in migration 0005 is actually enforceable.
    sqlite.exec('PRAGMA foreign_keys = ON');
    applyMigrations(sqlite);

    sqlite
      .prepare(
        'INSERT INTO threads (id, title, agent, updated_at, is_pinned) VALUES (?, ?, ?, ?, ?)'
      )
      .run('t1', 'title', 'personal assistant', '2026-01-01', 0);
    sqlite
      .prepare(
        'INSERT INTO messages (id, conversation_id, role, content, provider, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run('m1', 't1', 'user', 'the railway was delayed', 'local', 1);

    const insertVector = sqlite.prepare(
      'INSERT INTO message_vectors (message_id, embedding, model, created_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(message_id) DO UPDATE SET embedding = excluded.embedding, model = excluded.model, created_at = excluded.created_at'
    );
    insertVector.run('m1', JSON.stringify([1, 0, 0]), 'needle3-probe-pool', 1);
    // Second write for the same message upserts instead of failing on the PK.
    insertVector.run('m1', JSON.stringify([1, 0, 1]), 'needle3-probe-pool', 2);

    const rows = sqlite
      .prepare('SELECT embedding FROM message_vectors WHERE message_id = ?')
      .all('m1') as { embedding: string }[];
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].embedding)).toEqual([1, 0, 1]);

    sqlite.prepare('DELETE FROM messages WHERE id = ?').run('m1');
    const after = sqlite.prepare('SELECT * FROM message_vectors').all();
    expect(after).toHaveLength(0);

    sqlite
      .prepare(
        'INSERT INTO installed_plugins (plugin_id, version, manifest_json, enabled, installed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        'vela-personas',
        '1.0.0',
        JSON.stringify({ agents: [{ id: 'research-mentor', name: 'Research Mentor' }], owned_agent_ids: ['research-mentor'] }),
        1,
        '2026-12-16T00:00:00Z',
        '2026-12-16T00:00:00Z'
      );
    const installedRows = sqlite
      .prepare('SELECT plugin_id, version, enabled FROM installed_plugins WHERE plugin_id = ?')
      .all('vela-personas') as { plugin_id: string; version: string; enabled: number }[];
    expect(installedRows).toEqual([{ plugin_id: 'vela-personas', version: '1.0.0', enabled: 1 }]);
  });

  it('applies 0010_message_metrics and cascades deletes when messages or threads are deleted', () => {
    const { DatabaseSync } = require('node:sqlite');
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    applyMigrations(sqlite);

    sqlite
      .prepare(
        'INSERT INTO threads (id, title, agent, updated_at, is_pinned) VALUES (?, ?, ?, ?, ?)'
      )
      .run('t1', 'title', 'personal assistant', '2026-01-01', 0);
    sqlite
      .prepare(
        'INSERT INTO messages (id, conversation_id, role, content, provider, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run('m1', 't1', 'assistant', 'hello', 'local', 1);
    sqlite
      .prepare(
        'INSERT INTO messages (id, conversation_id, role, content, provider, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run('m2', 't1', 'assistant', 'world', 'local', 2);

    sqlite
      .prepare(
        'INSERT INTO message_metrics (message_id, conversation_id, turn_id, engine, created_at, data) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run('m1', 't1', 'm1', 'local-gguf', 100, JSON.stringify({ messageId: 'm1' }));
    sqlite
      .prepare(
        'INSERT INTO message_metrics (message_id, conversation_id, turn_id, engine, created_at, data) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run('m2', 't1', 'm2', 'local-gguf', 200, JSON.stringify({ messageId: 'm2' }));

    sqlite.prepare('DELETE FROM messages WHERE id = ?').run('m1');
    expect(sqlite.prepare('SELECT message_id FROM message_metrics').all()).toEqual([
      { message_id: 'm2' },
    ]);

    sqlite.prepare('DELETE FROM threads WHERE id = ?').run('t1');
    expect(sqlite.prepare('SELECT * FROM message_metrics').all()).toHaveLength(0);
  });
});

describe('empty-database bootstrap (W17-1)', () => {
  const DRIZZLE_TABLE_SQL =
    'CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)';

  function makeFakeRawDb(sqlite: any): any {
    return {
      execSync: (sql: string) => sqlite.exec(sql),
      runSync: (sql: string, params?: unknown[]) => sqlite.prepare(sql).run(...((params ?? []) as [])),
      getFirstSync: (sql: string) => sqlite.prepare(sql).get() ?? null,
    };
  }

  function readBootstrapSql(): string {
    const fs = require('fs');
    const path = require('path');
    return fs.readFileSync(path.join(__dirname, '../db/migrations/bootstrap.sql'), 'utf8');
  }

  function journalEntries(): { idx: number; when: number }[] {
    return (migrations.journal as { entries: { idx: number; when: number }[] }).entries;
  }

  function schemaSnapshot(sqlite: any): unknown {
    const objects = sqlite
      .prepare('SELECT type, name, tbl_name FROM sqlite_master ORDER BY type, name')
      .all();
    const normalizeSql = (sql: unknown) =>
      typeof sql === 'string' ? sql.replace(/`/g, '"').replace(/\s+/g, ' ').trim() : null;
    const triggers = sqlite
      .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
      .all()
      .map((row: any) => ({ name: row.name, tbl_name: row.tbl_name, sql: normalizeSql(row.sql) }));
    const tables: Record<string, unknown> = {};
    for (const obj of objects.filter((o: any) => o.type === 'table')) {
      const table = obj.name as string;
      tables[table] = {
        cols: sqlite.prepare(`PRAGMA table_info("${table}")`).all(),
        fk: sqlite
          .prepare(`PRAGMA foreign_key_list("${table}")`)
          .all()
          .map((fk: any) => ({
            table: fk.table,
            from: fk.from,
            to: fk.to,
            on_update: fk.on_update,
            on_delete: fk.on_delete,
            match: fk.match,
          })),
        idx: sqlite
          .prepare(`PRAGMA index_list("${table}")`)
          .all()
          .map((idx: any) => ({
            name: idx.name,
            unique: idx.unique,
            origin: idx.origin,
            partial: idx.partial,
            xinfo: sqlite
              .prepare(`PRAGMA index_xinfo("${idx.name}")`)
              .all()
              .map((x: any) => ({
                seqno: x.seqno,
                cid: x.cid,
                name: x.name,
                desc: x.desc,
                coll: x.coll,
                key: x.key,
              })),
          })),
      };
    }
    return { objects, triggers, tables };
  }

  function migratedDatabase(): any {
    const { DatabaseSync } = require('node:sqlite');
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    applyMigrations(sqlite);
    sqlite.exec(DRIZZLE_TABLE_SQL);
    for (const entry of journalEntries()) {
      sqlite.prepare('INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)').run('', entry.when);
    }
    return sqlite;
  }

  function emptyDatabase(): any {
    const { DatabaseSync } = require('node:sqlite');
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    return sqlite;
  }

  it('derives the stamp from the highest journal idx and rejects malformed journals', () => {
    const entries = journalEntries();
    expect(getLatestMigrationStamp({ entries })).toBe(entries[entries.length - 1].when);
    expect(getLatestMigrationStamp(null)).toBeNull();
    expect(getLatestMigrationStamp({ entries: [] })).toBeNull();
    expect(getLatestMigrationStamp({ entries: [{ idx: 0, when: 'now' }] })).toBeNull();
    expect(getLatestMigrationStamp({ entries: [{ idx: -1, when: 1 }] })).toBeNull();
  });

  it('creates a schema identical to the fully migrated database, with the latest stamp', () => {
    const migrated = migratedDatabase();
    const bootstrappedDb = emptyDatabase();
    const stamp = getLatestMigrationStamp(migrations.journal);

    expect(tryBootstrapEmptyDatabase(makeFakeRawDb(bootstrappedDb), stamp, readBootstrapSql())).toBe(true);
    expect(schemaSnapshot(bootstrappedDb)).toEqual(schemaSnapshot(migrated));

    const bootStamps = bootstrappedDb.prepare('SELECT hash, created_at FROM "__drizzle_migrations"').all();
    expect(bootStamps).toEqual([{ hash: '', created_at: stamp }]);
    const migratedMax = migrated
      .prepare('SELECT MAX(created_at) AS created_at FROM "__drizzle_migrations"')
      .get() as { created_at: number };
    expect(migratedMax.created_at).toBe(stamp);
    expect(
      migrated.prepare('SELECT COUNT(*) AS n FROM "__drizzle_migrations"').get()
    ).toEqual({ n: journalEntries().length });
  });

  it('refuses to bootstrap a non-empty database and leaves its objects untouched', () => {
    const sqlite = emptyDatabase();
    sqlite.exec('CREATE TABLE user_data (id text PRIMARY KEY, note text)');
    sqlite.prepare('INSERT INTO user_data VALUES (?, ?)').run('keep-me', 'precious');

    expect(isEmptySqliteDatabase(makeFakeRawDb(sqlite))).toBe(false);
    expect(
      tryBootstrapEmptyDatabase(makeFakeRawDb(sqlite), getLatestMigrationStamp(migrations.journal), readBootstrapSql())
    ).toBe(false);
    expect(sqlite.prepare('SELECT * FROM user_data').all()).toEqual([{ id: 'keep-me', note: 'precious' }]);
    expect(
      sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'threads'").all()
    ).toHaveLength(0);
  });

  it('refuses to bootstrap a partially migrated database', () => {
    const sqlite = emptyDatabase();
    applyMigrations(sqlite, { from: 0, to: 0 });
    const before = schemaSnapshot(sqlite);

    expect(
      tryBootstrapEmptyDatabase(makeFakeRawDb(sqlite), getLatestMigrationStamp(migrations.journal), readBootstrapSql())
    ).toBe(false);
    expect(schemaSnapshot(sqlite)).toEqual(before);
  });

  it('rolls back to a still-empty database when bootstrap SQL fails, so incremental migrate can run', () => {
    const sqlite = emptyDatabase();
    const brokenSql = 'CREATE TABLE `threads` (id text);\nTHIS IS NOT SQL;';
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(tryBootstrapEmptyDatabase(makeFakeRawDb(sqlite), 123, brokenSql)).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
    expect(sqlite.prepare('SELECT name FROM sqlite_master').all()).toHaveLength(0);
    expect(isEmptySqliteDatabase(makeFakeRawDb(sqlite))).toBe(true);
  });

  it('treats a failing emptiness probe as non-empty (fail-safe to incremental migrate)', () => {
    const throwingDb = {
      execSync: jest.fn(),
      runSync: jest.fn(),
      getFirstSync: jest.fn(() => {
        throw new Error('probe unavailable');
      }),
    };
    expect(isEmptySqliteDatabase(throwingDb)).toBe(false);
    expect(tryBootstrapEmptyDatabase(throwingDb, 123, readBootstrapSql())).toBe(false);
    expect(throwingDb.execSync).not.toHaveBeenCalledWith('BEGIN');
  });
});

describe('lazy native DB initialization and migration cache (W13-2)', () => {
  it('caches getSanitizedMigrations per input bundle reference', () => {
    const first = getSanitizedMigrations(migrations);
    const second = getSanitizedMigrations(migrations);
    expect(second).toBe(first);

    const custom = {
      ...migrations,
      migrations: {
        m0000: 'CREATE TABLE `x` (id text);\n--> statement-breakpoint\n',
      } as typeof migrations.migrations,
    };
    const customFirst = getSanitizedMigrations(custom);
    const customSecond = getSanitizedMigrations(custom);
    expect(customSecond).toBe(customFirst);
    expect(customFirst).not.toBe(first);
    expect(customFirst.migrations.m0000).toBe('CREATE TABLE `x` (id text);');
  });

  it('defers openDatabaseSync until initializeDatabase or proxy access', async () => {
    const { openDatabaseSync } = require('expo-sqlite');
    let isolatedClient!: typeof import('../db/client');
    (openDatabaseSync as jest.Mock).mockClear();

    jest.isolateModules(() => {
      isolatedClient = require('../db/client');
    });

    expect(openDatabaseSync).not.toHaveBeenCalled();
    expect(Boolean(isolatedClient.db)).toBe(true);
    expect(Boolean(isolatedClient.expoDb)).toBe(true);
    expect(openDatabaseSync).not.toHaveBeenCalled();

    await isolatedClient.initializeDatabase();
    expect(openDatabaseSync).toHaveBeenCalledTimes(1);
  });

  it('no-ops on web without calling openDatabaseSync or warning about expo-sqlite', async () => {
    const { Platform } = require('react-native');
    const { openDatabaseSync } = require('expo-sqlite');
    const originalOS = Platform.OS;
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    Platform.OS = 'web';
    (openDatabaseSync as jest.Mock).mockClear();

    try {
      let isolatedClient!: typeof import('../db/client');
      jest.isolateModules(() => {
        isolatedClient = require('../db/client');
      });

      expect(Boolean(isolatedClient.db)).toBe(true);
      expect(Boolean(isolatedClient.expoDb)).toBe(true);
      expect(isolatedClient.expoDb.execSync).toBeUndefined();
      await isolatedClient.initializeDatabase();

      expect(openDatabaseSync).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('Failed to open expo-sqlite database')
      );
    } finally {
      Platform.OS = originalOS;
      warnSpy.mockRestore();
    }
  });
});

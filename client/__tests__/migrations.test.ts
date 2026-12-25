import fs from 'fs';
import path from 'path';
import migrationConfig from '../db/migrations/migrations';
import journal from '../db/migrations/meta/_journal.json';
import snapshot0002 from '../db/migrations/meta/0002_snapshot.json';
import snapshot0003 from '../db/migrations/meta/0003_snapshot.json';

/**
 * Wayfinder #147 regression guard.
 *
 * drizzle-orm/expo-sqlite/migrator.js (0.45.2) resolves every journal entry via
 * `migrations[`m${idx.toString().padStart(4, '0')}`]`. The config used to export
 * an ARRAY of sql strings, so every lookup returned undefined and migrate()
 * threw "Missing migration: 0000_gorgeous_saracen" on every fresh install,
 * which left the app without any tables (threads/messages/operation_log/...).
 *
 * These tests mirror readMigrationFiles' contract so journal/config corruption
 * fails here in Jest instead of on device.
 */

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

const config = migrationConfig as {
  journal: { entries: JournalEntry[] };
  migrations: Record<string, string>;
};

describe('drizzle migration bundle (#147)', () => {
  it('exposes migrations as an object keyed m0000..mNNNN, not an array', () => {
    expect(Array.isArray(config.migrations)).toBe(false);
    expect(typeof config.migrations).toBe('object');
    expect(config.migrations).not.toBeNull();
    // Arrays would pass the object check above; assert the keyed shape directly.
    for (let i = 0; i < journal.entries.length; i++) {
      const key = `m${String(i).padStart(4, '0')}`;
      expect(Object.prototype.hasOwnProperty.call(config.migrations, key)).toBe(true);
    }
  });

  it('resolves every journal entry to non-empty SQL (readMigrationFiles contract)', () => {
    for (const entry of journal.entries) {
      const query = config.migrations[`m${entry.idx.toString().padStart(4, '0')}`];
      // Mirrors drizzle-orm 0.45.2: `if (!query) throw new Error("Missing migration: ...")`
      expect(query).toBeDefined();
      expect(typeof query).toBe('string');
      expect(query!.trim().length).toBeGreaterThan(0);
    }
  });

  it('never leaves an empty statement between breakpoints', () => {
    // drizzle's expo-sqlite migrator splits each bundle on
    // `--> statement-breakpoint` and prepares every fragment in order. A
    // TRAILING breakpoint (what drizzle-kit emits when it regenerates a file)
    // yields a final empty fragment, `exsqlite3_prepare` returns NULL for it and
    // the following `exsqlite3_bind_*` crashes the app on startup. Single
    // statement migrations therefore carry no marker at all; multi-statement
    // ones only separate real statements.
    for (const entry of journal.entries) {
      const key = `m${entry.idx.toString().padStart(4, '0')}`;
      const query = config.migrations[key];
      const fragments = query.split('--> statement-breakpoint');
      expect(fragments.length).toBeGreaterThan(0);
      for (const [i, fragment] of fragments.entries()) {
        if (i === fragments.length - 1 && fragment.trim() === '') {
          throw new Error(
            `${key} ends with a trailing "-->" statement-breakpoint; strip it (see client/db/client.ts sanitizeMigrationSql)`
          );
        }
        expect(fragment.trim().length).toBeGreaterThan(0);
        expect(fragment.replace(/--[^\n]*/g, '').trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('has unique journal tags', () => {
    const tags = journal.entries.map((e) => e.tag);
    expect(new Set(tags).size).toBe(tags.length);
  });

  it('has journal tags matching the drizzle-kit naming convention', () => {
    for (const entry of journal.entries) {
      expect(entry.tag).toMatch(/^\d{4}_/);
    }
  });

  it('has journal entries sorted by strictly increasing idx starting at 0', () => {
    journal.entries.forEach((entry, i) => {
      expect(entry.idx).toBe(i);
    });
  });

  it('has journal entries with strictly monotonically increasing timestamps (#356)', () => {
    for (let i = 1; i < journal.entries.length; i++) {
      const prev = journal.entries[i - 1];
      const curr = journal.entries[i];
      expect(curr.when).toBeGreaterThan(prev.when);
    }
  });

  it('scans raw .sql migration files to ensure none end with a trailing statement-breakpoint (#147, #356)', () => {
    const migrationsDir = path.resolve(__dirname, '../db/migrations');
    const sqlFiles = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql'));
    expect(sqlFiles.length).toBeGreaterThan(0);

    for (const sqlFile of sqlFiles) {
      const filePath = path.join(migrationsDir, sqlFile);
      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content.trim().length).toBeGreaterThan(0);

      const trimmed = content.trim();
      expect(trimmed.endsWith('--> statement-breakpoint')).toBe(false);

      const fragments = content.split('--> statement-breakpoint');
      const hasTrailingEmptyFragment = fragments.length > 0 && fragments[fragments.length - 1].trim() === '';
      expect(hasTrailingEmptyFragment).toBe(false);
    }
  });

  it('maps each journal tag to its positional migration key (tag digits === idx === m#### key)', () => {
    journal.entries.forEach((entry) => {
      const digits = entry.tag.slice(0, 4);
      expect(Number(digits)).toBe(entry.idx);
      expect(config.migrations[`m${digits}`]).toBeDefined();
    });
  });

  it('keeps the snapshot chain intact: 0003.prevId === 0002.id', () => {
    expect(snapshot0003.prevId).toBe(snapshot0002.id);
  });

  it('uses the sqlite snapshot format drizzle-kit expects', () => {
    expect(snapshot0003.version).toBe('6');
    expect(snapshot0003.dialect).toBe('sqlite');
  });

  it('describes the post-0003 schema (all prior tables plus task execution tables)', () => {
    const tables = Object.keys(snapshot0003.tables);
    for (const expected of [
      'threads',
      'messages',
      'operation_log',
      'tasks',
      'task_runs',
      'task_executions',
      'task_step_executions',
    ]) {
      expect(tables).toContain(expected);
    }
  });

  it('includes 0011_message_metrics in journal and migrations bundle with cascade FK and index', () => {
    const entry = journal.entries.find((e) => e.tag === '0011_message_metrics');
    expect(entry).toBeDefined();
    expect(entry?.idx).toBe(11);

    const sql = config.migrations.m0011;
    expect(sql).toBeDefined();
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS message_metrics');
    expect(sql).toContain('PRIMARY KEY');
    expect(sql).toMatch(/FOREIGN KEY\s*\(\s*message_id\s*\)\s*REFERENCES\s+messages\s*\(\s*id\s*\)\s*ON DELETE CASCADE/i);
    expect(sql).toContain(
      'CREATE INDEX IF NOT EXISTS idx_message_metrics_conv_created ON message_metrics(conversation_id, created_at DESC)'
    );

    const statements = sql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    expect(statements).toHaveLength(2);
    for (const stmt of statements) {
      expect(stmt.replace(/--[^\n]*/g, '').trim().length).toBeGreaterThan(0);
    }
  });

  it('never adds a NOT NULL column without DEFAULT in any ALTER TABLE migration', () => {
    for (const entry of journal.entries) {
      const key = `m${entry.idx.toString().padStart(4, '0')}`;
      const query = config.migrations[key];
      const statements = query.split('--> statement-breakpoint').map((s) => s.trim());
      for (const stmt of statements) {
        if (/^ALTER\s+TABLE\s+.+\s+ADD\s+/i.test(stmt) && /\bNOT\s+NULL\b/i.test(stmt)) {
          expect(stmt).toMatch(/\bDEFAULT\b/i);
        }
      }
    }
  });
});

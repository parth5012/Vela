import { eq } from 'drizzle-orm';
import { db } from './client';
import { installedPlugins, InstalledPluginEntity } from './schema';

export interface InstalledPluginRecord {
  plugin_id: string;
  version: string;
  manifest_json: string;
  enabled: boolean;
  installed_at: string;
  updated_at: string;
}

function toRecord(row: InstalledPluginEntity): InstalledPluginRecord {
  return {
    plugin_id: row.plugin_id,
    version: row.version,
    manifest_json: row.manifest_json,
    enabled: !!row.enabled,
    installed_at: row.installed_at,
    updated_at: row.updated_at,
  };
}

export async function listInstalledPlugins(): Promise<InstalledPluginRecord[]> {
  if (!db) return [];
  const rows = (await db.select().from(installedPlugins)) as InstalledPluginEntity[];
  return rows.map(toRecord);
}

export async function upsertInstalledPlugin(
  record: InstalledPluginRecord
): Promise<InstalledPluginRecord> {
  if (!db) return record;
  await db
    .insert(installedPlugins)
    .values({
      plugin_id: record.plugin_id,
      version: record.version,
      manifest_json: record.manifest_json,
      enabled: record.enabled,
      installed_at: record.installed_at,
      updated_at: record.updated_at,
    })
    .onConflictDoUpdate({
      target: installedPlugins.plugin_id,
      set: {
        version: record.version,
        manifest_json: record.manifest_json,
        enabled: record.enabled,
        updated_at: record.updated_at,
      },
    });
  return record;
}

export async function removeInstalledPlugin(pluginId: string): Promise<void> {
  if (!db) return;
  await db.delete(installedPlugins).where(eq(installedPlugins.plugin_id, pluginId));
}

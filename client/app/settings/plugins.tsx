import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import {
  AuroraScreen,
  Card,
  Label,
  PrimaryButton,
  useAurora,
} from '../../components/ui/settingsKit';
import { CatalogPlugin, usePluginStore } from '../../store/usePluginStore';

function PluginDetailCard({
  plugin,
  loading,
  disabled,
  onClose,
  onInstall,
  onUninstall,
}: {
  plugin: CatalogPlugin;
  loading: boolean;
  disabled: boolean;
  onClose: () => void;
  onInstall: (pluginId: string) => void;
  onUninstall: (pluginId: string) => void;
}) {
  const { colors, sizes } = useAurora();
  const actionLabel = plugin.installed ? 'Uninstall Plugin' : 'Install Plugin';
  const displayVersion = plugin.installed ? plugin.installed_version || plugin.version : plugin.version;
  const handlePress = () => {
    if (plugin.installed) {
      onUninstall(plugin.id);
    } else {
      onInstall(plugin.id);
    }
  };

  return (
    <Card>
      <View style={styles.detailHeader}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: colors.text, fontSize: sizes.title }]}>
            {plugin.name}
          </Text>
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub, marginTop: 2 }}>
            {`v${displayVersion} · ${plugin.installed ? 'Installed' : 'Available'}`}
          </Text>
        </View>
        <Pressable onPress={onClose} hitSlop={10}>
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>Close</Text>
        </Pressable>
      </View>

      <Text style={{ color: colors.text, fontSize: sizes.text }}>{plugin.description}</Text>

      <Label>{`Bundled Agents (${plugin.agents.length})`}</Label>
      {plugin.agents.map((agent) => (
        <View
          key={agent.id}
          style={[styles.agentRow, { borderColor: colors.glassBorder, backgroundColor: colors.card }]}
        >
          <Text style={{ color: colors.text, fontSize: sizes.text, fontWeight: '600' }}>
            {agent.name}
          </Text>
          {agent.description ? (
            <Text style={{ color: colors.textMuted, fontSize: sizes.sub, marginTop: 2 }}>
              {agent.description}
            </Text>
          ) : null}
        </View>
      ))}

      <PrimaryButton
        label={actionLabel}
        loading={loading}
        disabled={disabled}
        onPress={handlePress}
      />
    </Card>
  );
}

function PluginRow({
  plugin,
  busy,
  onSelect,
  onInstall,
  onUninstall,
}: {
  plugin: CatalogPlugin;
  busy: boolean;
  onSelect: (pluginId: string) => void;
  onInstall: (pluginId: string) => void;
  onUninstall: (pluginId: string) => void;
}) {
  const { colors, sizes, aurora } = useAurora();
  return (
    <Pressable
      testID={`plugin-row-${plugin.id}`}
      onPress={() => onSelect(plugin.id)}
      style={[styles.pluginRow, { borderColor: colors.glassBorder, backgroundColor: colors.card }]}
    >
      <View style={{ flex: 1, marginRight: 10 }}>
        <Text style={{ color: colors.text, fontSize: sizes.text, fontWeight: '600' }}>
          {plugin.name}
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: sizes.sub, marginTop: 2 }} numberOfLines={2}>
          {plugin.description}
        </Text>
        <Text style={{ color: colors.textDark, fontSize: sizes.sub, marginTop: 4 }}>
          {`v${plugin.version} · ${plugin.agents.length} agents`}
        </Text>
      </View>
      <Pressable
        testID={`plugin-action-${plugin.id}`}
        disabled={busy}
        onPress={() => (plugin.installed ? onUninstall(plugin.id) : onInstall(plugin.id))}
        style={[
          styles.badgeButton,
          {
            borderColor: plugin.installed ? colors.glassBorder : aurora.acc1,
            backgroundColor: plugin.installed ? colors.glass : aurora.acc1,
          },
        ]}
      >
        <Text
          style={{
            color: plugin.installed ? colors.text : aurora.onAccent,
            fontSize: sizes.sub,
            fontWeight: '600',
          }}
        >
          {plugin.installed ? 'Uninstall' : 'Install'}
        </Text>
      </Pressable>
    </Pressable>
  );
}

export default function PluginsScreen() {
  const { colors, sizes } = useAurora();
  const catalog = usePluginStore((s) => s.catalog);
  const installed = usePluginStore((s) => s.installed);
  const loading = usePluginStore((s) => s.loading);
  const busyPluginId = usePluginStore((s) => s.busyPluginId);
  const error = usePluginStore((s) => s.error);
  const loadCatalog = usePluginStore((s) => s.loadCatalog);
  const installPlugin = usePluginStore((s) => s.installPlugin);
  const uninstallPlugin = usePluginStore((s) => s.uninstallPlugin);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    loadCatalog().catch(() => undefined);
  }, [loadCatalog]);

  const selectedPlugin = catalog.find((item) => item.id === selectedId) ?? null;

  const triggerInstall = (id: string) => {
    installPlugin(id).catch(() => undefined);
  };
  const triggerUninstall = (id: string) => {
    uninstallPlugin(id).catch(() => undefined);
  };

  return (
    <AuroraScreen
      title="Plugins"
      subtitle="Browse and install declarative plugin packs from your connected server."
    >
      {error ? (
        <Card>
          <Text style={{ color: '#dc2626', fontSize: sizes.sub }}>{error}</Text>
        </Card>
      ) : null}

      {selectedPlugin ? (
        <PluginDetailCard
          plugin={selectedPlugin}
          loading={busyPluginId === selectedPlugin.id}
          disabled={busyPluginId !== null}
          onClose={() => setSelectedId(null)}
          onInstall={triggerInstall}
          onUninstall={triggerUninstall}
        />
      ) : null}

      <Card>
        <Label>{`Catalog (${catalog.length})`}</Label>
        {loading && catalog.length === 0 ? (
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>Loading catalog...</Text>
        ) : catalog.length === 0 ? (
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>
            No plugins available yet. Connect to your Vela server to load the catalog.
          </Text>
        ) : (
          catalog.map((plugin) => (
            <PluginRow
              key={plugin.id}
              plugin={plugin}
              busy={busyPluginId !== null}
              onSelect={setSelectedId}
              onInstall={triggerInstall}
              onUninstall={triggerUninstall}
            />
          ))
        )}
      </Card>

      <Card>
        <Label>{`Installed (${installed.length})`}</Label>
        {installed.length === 0 ? (
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>
            No plugins installed yet.
          </Text>
        ) : (
          installed.map((item) => (
            <View
              key={item.plugin_id}
              style={[
                styles.pluginRow,
                { borderColor: colors.glassBorder, backgroundColor: colors.card },
              ]}
            >
              <Text style={{ color: colors.text, fontSize: sizes.sub, flex: 1 }}>
                {`${item.plugin_id} (v${item.version})`}
              </Text>
              <Pressable
                testID={`installed-uninstall-${item.plugin_id}`}
                disabled={busyPluginId !== null}
                onPress={() => triggerUninstall(item.plugin_id)}
                style={[
                  styles.badgeButton,
                  { borderColor: colors.glassBorder, backgroundColor: colors.glass },
                ]}
              >
                <Text style={{ color: colors.text, fontSize: sizes.sub, fontWeight: '600' }}>
                  Uninstall
                </Text>
              </Pressable>
            </View>
          ))
        )}
      </Card>
    </AuroraScreen>
  );
}

const styles = StyleSheet.create({
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    fontWeight: '700',
  },
  pluginRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  agentRow: {
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  badgeButton: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
});

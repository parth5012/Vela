import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { AuroraScreen, Card, Label, useAurora } from '../../components/ui/settingsKit';
import { useConfigStore } from '../../store/useConfigStore';
import { usePluginStore } from '../../store/usePluginStore';
import { confirmDestructive } from '../../utils/confirmDestructive';

export default function PluginsScreen() {
  const router = useRouter();
  const { colors, sizes, aurora } = useAurora();
  const apiUrl = useConfigStore((state) => state.apiUrl);
  const apiKey = useConfigStore((state) => state.apiKey);
  const catalog = usePluginStore((state) => state.catalog);
  const installedStarters = usePluginStore((state) => state.installedStarters);
  const installPlugin = usePluginStore((state) => state.installPlugin);
  const uninstallPlugin = usePluginStore((state) => state.uninstallPlugin);

  const connection = { apiUrl, apiKey };
  const installedPluginIds = new Set(installedStarters.map((starter) => starter.pluginId));

  const confirmUninstall = (pluginId: string) => {
    confirmDestructive(
      'Remove plugin starters',
      `Remove every starter card from "${pluginId}"?`,
      () => {
        void uninstallPlugin(pluginId, connection);
      }
    );
  };

  return (
    <AuroraScreen
      title="Plugins"
      subtitle="Declarative starter packs. Installed cards also appear on the welcome screen."
      onBack={() => router.navigate('/settings')}
    >
      <Card>
        <Label>Installed Starters ({installedStarters.length})</Label>
        {installedStarters.length === 0 ? (
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>
            No plugin starters installed.
          </Text>
        ) : (
          installedStarters.map((starter, index) => (
            <View
              key={starter.id ?? `starter-${index}`}
              testID={`plugin-row-${starter.id ?? `starter-${index}`}`}
              style={[
                styles.row,
                { borderColor: colors.glassBorder, backgroundColor: 'rgba(0,0,0,0.25)' },
              ]}
            >
              <View style={styles.rowBody}>
                <Text style={{ color: colors.text, fontSize: sizes.text, fontWeight: '600' }}>
                  {starter.label}
                </Text>
                <Text
                  style={{ color: colors.textMuted, fontSize: sizes.sub - 1, marginTop: 2 }}
                  numberOfLines={2}
                >
                  {starter.text}
                </Text>
                <Text style={{ color: colors.textDark, fontSize: sizes.sub - 1, marginTop: 2 }}>
                  {starter.agent} · {starter.pluginId}
                </Text>
              </View>
              <Pressable
                onPress={() => confirmUninstall(starter.pluginId)}
                hitSlop={10}
                testID={`plugin-remove-${starter.pluginId}`}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${starter.pluginId} starters`}
              >
                <Text style={{ color: '#f87171', fontSize: sizes.text }}>✕ Remove</Text>
              </Pressable>
            </View>
          ))
        )}
      </Card>

      <Card>
        <Label>Catalog{catalog.length > 0 ? ` (${catalog.length})` : ''}</Label>
        {catalog.length === 0 ? (
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>
            No plugins in the catalog. Connect to a Vela server to load starter packs.
          </Text>
        ) : (
          catalog.map((plugin, index) => {
            const installed = installedPluginIds.has(plugin.id);
            return (
              <View
                key={plugin.id}
                style={[
                  styles.catalogBlock,
                  index > 0 && { borderTopWidth: 1, borderTopColor: colors.glassBorder },
                ]}
              >
                <View style={styles.catalogHeader}>
                  <View style={styles.rowBody}>
                    <Text style={{ color: colors.text, fontSize: sizes.text, fontWeight: '600' }}>
                      {plugin.name}
                    </Text>
                    <Text style={{ color: colors.textMuted, fontSize: sizes.sub - 1, marginTop: 2 }}>
                      v{plugin.version} · {plugin.starter_cards.length} starters
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => {
                      if (installed) {
                        confirmUninstall(plugin.id);
                      } else {
                        void installPlugin(plugin, connection);
                      }
                    }}
                    hitSlop={10}
                    testID={`plugin-toggle-${plugin.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`${installed ? 'Uninstall' : 'Install'} ${plugin.name}`}
                  >
                    <Text
                      style={{
                        color: installed ? '#f87171' : aurora.acc1,
                        fontSize: sizes.text,
                        fontWeight: '600',
                      }}
                    >
                      {installed ? 'Uninstall' : 'Install'}
                    </Text>
                  </Pressable>
                </View>
                {plugin.starter_cards.map((card, cardIndex) => (
                  <View
                    key={card.id ?? `${plugin.id}-${cardIndex}`}
                    style={[
                      styles.starterRow,
                      { borderColor: colors.glassBorder, backgroundColor: 'rgba(0,0,0,0.2)' },
                    ]}
                  >
                    <Text style={{ color: colors.text, fontSize: sizes.text - 1, fontWeight: '600' }}>
                      {card.label}
                    </Text>
                    <Text
                      style={{ color: colors.textMuted, fontSize: sizes.sub - 1, marginTop: 2 }}
                      numberOfLines={2}
                    >
                      {card.text}
                    </Text>
                    {card.agent ? (
                      <View style={[styles.agentBadge, { borderColor: colors.glassBorder }]}>
                        <Text style={{ color: colors.textMuted, fontSize: sizes.sub - 2 }}>
                          {card.agent}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ))}
              </View>
            );
          })
        )}
      </Card>
    </AuroraScreen>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 8,
  },
  rowBody: {
    flex: 1,
    marginRight: 8,
  },
  catalogBlock: {
    paddingVertical: 12,
  },
  catalogHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  starterRow: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 6,
  },
  agentBadge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginTop: 6,
  },
});

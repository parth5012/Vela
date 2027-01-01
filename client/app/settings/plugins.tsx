import React, { useCallback, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  AuroraScreen,
  Card,
  Label,
  PrimaryButton,
  useAurora,
} from '../../components/ui/settingsKit';
import { useConfigStore } from '../../store/useConfigStore';
import {
  CatalogPlugin,
  InstalledPluginSummary,
  InstalledStarter,
  PluginConnection,
  usePluginStore,
} from '../../store/usePluginStore';
import type { PluginManifest as StarterManifest } from '../../utils/pluginStarters';
import { readHasShizuku } from '../../utils/shizukuReadiness';
import { getTool } from '../../utils/toolRegistry';
import { confirmDestructive } from '../../utils/confirmDestructive';

function pluginRequiresShizuku(plugin: CatalogPlugin): boolean {
  return (
    plugin.id === 'vela-shizuku' ||
    plugin.capability_status != null ||
    (plugin.tools ?? []).some((tool) => tool.capabilities?.needsShizuku === true)
  );
}

function getEnvRequirements(plugin: CatalogPlugin) {
  return plugin.env_requirements ?? [];
}

function toolRequiresApiKey(
  tool: { name: string; capabilities?: Record<string, boolean> },
  plugin: CatalogPlugin
): boolean {
  return Boolean(
    tool.capabilities?.needsApiKey === true ||
      getTool(tool.name)?.needsApiKey === true ||
      getEnvRequirements(plugin).some((req) => req.tool === tool.name)
  );
}

function pluginHasApiKeyRequirements(plugin: CatalogPlugin): boolean {
  return (
    getEnvRequirements(plugin).length > 0 ||
    plugin.env_status != null ||
    (plugin.tools ?? []).some((tool) => toolRequiresApiKey(tool, plugin))
  );
}

function pluginHasMissingApiKey(plugin: CatalogPlugin): boolean {
  if (plugin.env_status != null) {
    return !plugin.env_status.all_satisfied;
  }
  return getEnvRequirements(plugin).length > 0;
}

function isToolKeyReady(toolName: string, plugin: CatalogPlugin): boolean {
  const toolStatus = plugin.env_status?.tools?.[toolName];
  if (toolStatus != null) {
    return Boolean(toolStatus.enabled);
  }
  return false;
}

function resolveEnvSettingsRoute(plugin: CatalogPlugin): string {
  const missingSet = new Set(plugin.env_status?.missing_keys ?? []);
  const reqs = getEnvRequirements(plugin);
  const candidate =
    reqs.find((req) => missingSet.has(req.key) && req.settings_route)?.settings_route ??
    reqs.find((req) => req.settings_route)?.settings_route;
  if (candidate && candidate.startsWith('/settings/')) {
    return candidate;
  }
  return '/settings/cloud-providers';
}

function formatScopeLabel(scope: string): string {
  const parts = scope.split('/');
  return parts[parts.length - 1] || scope;
}

function getBundleAgents(plugin: CatalogPlugin) {
  const combined = [...plugin.agents];
  if (plugin.agent && !combined.some((item) => item.id === plugin.agent!.id)) {
    combined.push(plugin.agent);
  }
  return combined;
}

function formatPluginMeta(plugin: CatalogPlugin): string {
  const parts = [`v${plugin.version}`];
  const agentCount = getBundleAgents(plugin).length;
  if (agentCount > 0) {
    parts.push(`${agentCount} ${agentCount === 1 ? 'agent' : 'agents'}`);
  }
  const skillCount = plugin.skills?.length ?? 0;
  if (skillCount > 0) {
    parts.push(`${skillCount} skills`);
  }
  const toolCount = plugin.tools?.length ?? 0;
  if (toolCount > 0) {
    parts.push(`${toolCount} tools`);
  }
  if (agentCount === 0 && skillCount === 0 && toolCount === 0) {
    parts.push('0 items');
  }
  return parts.join(' · ');
}

function ShizukuStatusBadge({
  plugin,
  hasShizuku,
  testIDPrefix = 'plugin-shizuku-badge',
}: {
  plugin: CatalogPlugin;
  hasShizuku: boolean;
  testIDPrefix?: string;
}) {
  const { colors, sizes, aurora } = useAurora();
  if (!pluginRequiresShizuku(plugin)) return null;
  return (
    <View
      testID={`${testIDPrefix}-${plugin.id}`}
      style={[
        styles.agentBadge,
        {
          borderColor: hasShizuku ? aurora.acc1 : colors.glassBorder,
          backgroundColor: hasShizuku ? aurora.acc1 : colors.glass,
        },
      ]}
    >
      <Text
        style={{
          color: hasShizuku ? aurora.onAccent : colors.textMuted,
          fontSize: sizes.sub - 2,
          fontWeight: '600',
        }}
      >
        {hasShizuku ? 'Shizuku ready' : 'Shizuku required'}
      </Text>
    </View>
  );
}

function ApiKeyStatusBadge({
  plugin,
  testIDPrefix = 'plugin-apikey-badge',
}: {
  plugin: CatalogPlugin;
  testIDPrefix?: string;
}) {
  const { colors, sizes, aurora } = useAurora();
  if (!pluginHasApiKeyRequirements(plugin)) return null;
  const isConfigured = plugin.env_status?.all_satisfied === true;
  return (
    <View
      testID={`${testIDPrefix}-${plugin.id}`}
      style={[
        styles.agentBadge,
        {
          borderColor: isConfigured ? aurora.acc1 : colors.glassBorder,
          backgroundColor: isConfigured ? aurora.acc1 : colors.glass,
        },
      ]}
    >
      <Text
        style={{
          color: isConfigured ? aurora.onAccent : colors.textMuted,
          fontSize: sizes.sub - 2,
          fontWeight: '600',
        }}
      >
        {isConfigured ? 'Keys configured' : 'API key required'}
      </Text>
    </View>
  );
}

function OAuthStatusBadge({
  plugin,
  testIDPrefix = 'plugin-oauth-badge',
}: {
  plugin: CatalogPlugin;
  testIDPrefix?: string;
}) {
  const { colors, sizes, aurora } = useAurora();
  const scopes = plugin.oauth_scopes ?? [];
  if (scopes.length === 0) return null;
  const isGranted = Boolean(plugin.grant_status?.granted);
  return (
    <View
      testID={`${testIDPrefix}-${plugin.id}`}
      style={[
        styles.agentBadge,
        {
          borderColor: isGranted ? aurora.acc1 : colors.glassBorder,
          backgroundColor: isGranted ? aurora.acc1 : colors.glass,
        },
      ]}
    >
      <Text
        style={{
          color: isGranted ? aurora.onAccent : colors.textMuted,
          fontSize: sizes.sub - 2,
          fontWeight: '600',
        }}
      >
        {isGranted ? 'OAuth connected' : 'OAuth required'}
      </Text>
    </View>
  );
}

function SkillDetailRow({
  skill,
  disabled,
  onToggleSkill,
}: {
  skill: { name: string; description: string; prompt: string; enabled?: boolean };
  disabled: boolean;
  onToggleSkill: (skillName: string, enabled: boolean) => void;
}) {
  const { colors, sizes, aurora } = useAurora();
  const isEnabled = Boolean(skill.enabled);
  return (
    <View
      style={[styles.agentRow, { borderColor: colors.glassBorder, backgroundColor: colors.card }]}
    >
      <View style={styles.detailHeader}>
        <View style={styles.rowBody}>
          <Text style={{ color: colors.text, fontSize: sizes.text, fontWeight: '600' }}>
            {skill.name}
          </Text>
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub, marginTop: 2 }}>
            {skill.description}
          </Text>
        </View>
        <Pressable
          testID={`skill-toggle-${skill.name}`}
          accessibilityRole="switch"
          accessibilityState={{ checked: isEnabled }}
          disabled={disabled}
          onPress={() => onToggleSkill(skill.name, !isEnabled)}
          style={[
            styles.badgeButton,
            {
              borderColor: isEnabled ? aurora.acc1 : colors.glassBorder,
              backgroundColor: isEnabled ? aurora.acc1 : colors.glass,
            },
          ]}
        >
          <Text
            style={{
              color: isEnabled ? aurora.onAccent : colors.text,
              fontSize: sizes.sub,
              fontWeight: '600',
            }}
          >
            {isEnabled ? 'Enabled' : 'Disabled'}
          </Text>
        </Pressable>
      </View>
      <Text
        testID={`skill-prompt-preview-${skill.name}`}
        selectable
        style={[
          styles.promptPreview,
          {
            color: colors.textMuted,
            fontSize: sizes.sub - 1,
            borderColor: colors.glassBorder,
            backgroundColor: colors.glass,
          },
        ]}
      >
        {skill.prompt}
      </Text>
    </View>
  );
}

function PluginDetailCard({
  plugin,
  loading,
  disabled,
  hasShizuku,
  onClose,
  onInstall,
  onUninstall,
  onToggleSkill,
  onOpenConnection,
  onOpenShizuku,
  onOpenEnvSettings,
}: {
  plugin: CatalogPlugin;
  loading: boolean;
  disabled: boolean;
  hasShizuku: boolean;
  onClose: () => void;
  onInstall: (plugin: CatalogPlugin) => void;
  onUninstall: (pluginId: string) => void;
  onToggleSkill: (skillName: string, enabled: boolean) => void;
  onOpenConnection: () => void;
  onOpenShizuku: () => void;
  onOpenEnvSettings: (route: string) => void;
}) {
  const { colors, sizes, aurora } = useAurora();
  const actionLabel = plugin.installed ? 'Uninstall Plugin' : 'Install Plugin';
  const displayVersion = plugin.installed
    ? plugin.installed_version || plugin.version
    : plugin.version;
  const skills = plugin.skills ?? [];
  const tools = plugin.tools ?? [];
  const oauthScopes = plugin.oauth_scopes ?? [];
  const envRequirements = getEnvRequirements(plugin);
  const uniqueEnvKeys = Array.from(new Set(envRequirements.map((r) => r.key)));
  const missingEnvKeys = new Set(plugin.env_status?.missing_keys ?? uniqueEnvKeys);
  const needsApiKeyConfig = pluginHasApiKeyRequirements(plugin) && pluginHasMissingApiKey(plugin);
  const missingHasFallback = envRequirements.some(
    (req) => missingEnvKeys.has(req.key) && Boolean(req.fallback)
  );
  const envSettingsRoute = resolveEnvSettingsRoute(plugin);
  const bundledAgents = getBundleAgents(plugin);
  const missingScopes = new Set(plugin.grant_status?.missing_scopes ?? oauthScopes);
  const needsOAuthGrant = oauthScopes.length > 0 && !plugin.grant_status?.granted;
  const requiresShizuku = pluginRequiresShizuku(plugin);
  const shizukuBlocked = !plugin.installed && requiresShizuku && !hasShizuku;

  return (
    <Card>
      <View style={styles.detailHeader}>
        <View style={styles.rowBody}>
          <Text style={[styles.title, { color: colors.text, fontSize: sizes.title }]}>
            {plugin.name}
          </Text>
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub, marginTop: 2 }}>
            {`v${displayVersion} · ${plugin.installed ? 'Installed' : 'Available'}`}
          </Text>
          <OAuthStatusBadge plugin={plugin} testIDPrefix="plugin-detail-oauth-badge" />
          <ShizukuStatusBadge
            plugin={plugin}
            hasShizuku={hasShizuku}
            testIDPrefix="plugin-detail-shizuku-badge"
          />
          <ApiKeyStatusBadge plugin={plugin} testIDPrefix="plugin-detail-apikey-badge" />
        </View>
        <Pressable onPress={onClose} hitSlop={10}>
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>Close</Text>
        </Pressable>
      </View>

      <Text style={{ color: colors.text, fontSize: sizes.text }}>{plugin.description}</Text>

      {requiresShizuku && !hasShizuku ? (
        <>
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub, marginTop: 8 }}>
            Shizuku is not ready on this device. Install and grant Shizuku permission before
            installing this plugin.
          </Text>
          <Pressable
            testID={`plugin-shizuku-setup-${plugin.id}`}
            accessibilityRole="link"
            onPress={onOpenShizuku}
            style={[
              styles.connectLink,
              { borderColor: aurora.acc1, backgroundColor: colors.card, marginTop: 8 },
            ]}
          >
            <Text style={{ color: aurora.acc1, fontSize: sizes.sub, fontWeight: '600' }}>
              Set up Shizuku in Settings →
            </Text>
          </Pressable>
        </>
      ) : null}

      {oauthScopes.length > 0 ? (
        <>
          <Label>{`Required OAuth Scopes (${oauthScopes.length})`}</Label>
          <View style={styles.scopeChipRow}>
            {oauthScopes.map((scope) => {
              const label = formatScopeLabel(scope);
              const isMissing = missingScopes.has(scope);
              return (
                <View
                  key={scope}
                  testID={`oauth-scope-chip-${label}`}
                  style={[
                    styles.agentBadge,
                    {
                      borderColor: isMissing ? colors.glassBorder : aurora.acc1,
                      backgroundColor: isMissing ? colors.glass : aurora.acc1,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: isMissing ? colors.text : aurora.onAccent,
                      fontSize: sizes.sub - 2,
                      fontWeight: '600',
                    }}
                  >
                    {label}
                  </Text>
                </View>
              );
            })}
          </View>
          {needsOAuthGrant ? (
            <Pressable
              testID={`plugin-oauth-connect-${plugin.id}`}
              accessibilityRole="link"
              onPress={onOpenConnection}
              style={[
                styles.connectLink,
                { borderColor: aurora.acc1, backgroundColor: colors.card },
              ]}
            >
              <Text style={{ color: aurora.acc1, fontSize: sizes.sub, fontWeight: '600' }}>
                {`Connect ${plugin.name} in Settings →`}
              </Text>
            </Pressable>
          ) : null}
        </>
      ) : null}

      {uniqueEnvKeys.length > 0 || needsApiKeyConfig ? (
        <>
          {uniqueEnvKeys.length > 0 ? (
            <>
              <Label>{`Required API Keys (${uniqueEnvKeys.length})`}</Label>
              <View style={styles.scopeChipRow}>
                {uniqueEnvKeys.map((keyName) => {
                  const isMissing = missingEnvKeys.has(keyName);
                  return (
                    <View
                      key={keyName}
                      testID={`env-key-chip-${keyName}`}
                      style={[
                        styles.agentBadge,
                        {
                          borderColor: isMissing ? colors.glassBorder : aurora.acc1,
                          backgroundColor: isMissing ? colors.glass : aurora.acc1,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: isMissing ? colors.text : aurora.onAccent,
                          fontSize: sizes.sub - 2,
                          fontWeight: '600',
                        }}
                      >
                        {keyName}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </>
          ) : null}
          {needsApiKeyConfig ? (
            <>
              <Text style={{ color: colors.textMuted, fontSize: sizes.sub, marginBottom: 8 }}>
                {missingEnvKeys.size > 0
                  ? `Set ${Array.from(missingEnvKeys).join(', ')} in your Vela backend server environment (.env or host env vars) and restart the server.${missingHasFallback ? ' Fallback modes remain active until configured.' : ''}`
                  : 'Configure the required API key(s) in your Vela backend server environment (.env or host env vars) and restart the server.'}
              </Text>
              <Pressable
                testID={`plugin-apikey-settings-${plugin.id}`}
                accessibilityRole="link"
                onPress={() => onOpenEnvSettings(envSettingsRoute)}
                style={[
                  styles.connectLink,
                  { borderColor: aurora.acc1, backgroundColor: colors.card },
                ]}
              >
                <Text style={{ color: aurora.acc1, fontSize: sizes.sub, fontWeight: '600' }}>
                  Configure API keys in Settings →
                </Text>
              </Pressable>
            </>
          ) : null}
        </>
      ) : null}

      {tools.length > 0 ? (
        <>
          <Label>{`Bundled Tools (${tools.length})`}</Label>
          {tools.map((tool) => {
            const description = getTool(tool.name)?.description || tool.description;
            const requiresKey = toolRequiresApiKey(tool, plugin);
            const keyReady = isToolKeyReady(tool.name, plugin);
            const toolStatus = plugin.env_status?.tools?.[tool.name];
            const fallback = toolStatus
              ? (toolStatus.fallback_active ?? toolStatus.fallback_available) && toolStatus.fallback
                ? toolStatus.fallback
                : null
              : envRequirements.find((r) => r.tool === tool.name && r.optional !== false)?.fallback ??
                null;
            return (
              <View
                key={tool.name}
                style={[styles.agentRow, { borderColor: colors.glassBorder, backgroundColor: colors.card }]}
              >
                <Text style={{ color: colors.text, fontSize: sizes.text, fontWeight: '600' }}>
                  {tool.name}
                </Text>
                <Text style={{ color: colors.textMuted, fontSize: sizes.sub, marginTop: 2 }}>
                  {description}
                </Text>
                {tool.capabilities?.needsShizuku ? (
                  <View
                    testID={`tool-capability-badge-${tool.name}`}
                    style={[
                      styles.agentBadge,
                      { borderColor: colors.glassBorder, backgroundColor: colors.glass },
                    ]}
                  >
                    <Text
                      style={{
                        color: colors.textMuted,
                        fontSize: sizes.sub - 2,
                        fontWeight: '600',
                      }}
                    >
                      needsShizuku
                    </Text>
                  </View>
                ) : null}
                {requiresKey ? (
                  <View
                    testID={`tool-apikey-badge-${tool.name}`}
                    style={[
                      styles.agentBadge,
                      {
                        borderColor: keyReady ? aurora.acc1 : colors.glassBorder,
                        backgroundColor: keyReady ? aurora.acc1 : colors.glass,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: keyReady ? aurora.onAccent : colors.textMuted,
                        fontSize: sizes.sub - 2,
                        fontWeight: '600',
                      }}
                    >
                      {keyReady
                        ? 'Key ready'
                        : fallback
                          ? `Key required · fallback: ${fallback}`
                          : 'Key required'}
                    </Text>
                  </View>
                ) : null}
              </View>
            );
          })}
        </>
      ) : null}

      {bundledAgents.length > 0 ? (
        <>
          <Label>{`Bundled Agents (${bundledAgents.length})`}</Label>
          {bundledAgents.map((agent) => (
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
        </>
      ) : null}

      {skills.length > 0 ? (
        <>
          <Label>{`Bundled Skills (${skills.length})`}</Label>
          {skills.map((skill) => (
            <SkillDetailRow
              key={skill.name}
              skill={skill}
              disabled={disabled}
              onToggleSkill={onToggleSkill}
            />
          ))}
        </>
      ) : null}

      <PrimaryButton
        label={actionLabel}
        loading={loading}
        disabled={disabled || shizukuBlocked}
        onPress={() => (plugin.installed ? onUninstall(plugin.id) : onInstall(plugin))}
      />
    </Card>
  );
}

function PluginRow({
  plugin,
  busy,
  hasShizuku,
  onSelect,
  onInstall,
  onUninstall,
}: {
  plugin: CatalogPlugin;
  busy: boolean;
  hasShizuku: boolean;
  onSelect: (pluginId: string) => void;
  onInstall: (plugin: CatalogPlugin) => void;
  onUninstall: (pluginId: string) => void;
}) {
  const { colors, sizes, aurora } = useAurora();
  const shizukuBlocked = !plugin.installed && pluginRequiresShizuku(plugin) && !hasShizuku;
  return (
    <Pressable
      testID={`plugin-row-${plugin.id}`}
      onPress={() => onSelect(plugin.id)}
      style={[styles.pluginRow, { borderColor: colors.glassBorder, backgroundColor: colors.card }]}
    >
      <View style={styles.rowBody}>
        <Text style={{ color: colors.text, fontSize: sizes.text, fontWeight: '600' }}>
          {plugin.name}
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: sizes.sub, marginTop: 2 }} numberOfLines={2}>
          {plugin.description}
        </Text>
        <Text style={{ color: colors.textDark, fontSize: sizes.sub, marginTop: 4 }}>
          {formatPluginMeta(plugin)}
        </Text>
        <OAuthStatusBadge plugin={plugin} />
        <ShizukuStatusBadge plugin={plugin} hasShizuku={hasShizuku} />
        <ApiKeyStatusBadge plugin={plugin} />
      </View>
      <Pressable
        testID={`plugin-action-${plugin.id}`}
        disabled={busy || shizukuBlocked}
        onPress={() => (plugin.installed ? onUninstall(plugin.id) : onInstall(plugin))}
        style={[
          styles.badgeButton,
          {
            borderColor: plugin.installed || shizukuBlocked ? colors.glassBorder : aurora.acc1,
            backgroundColor: plugin.installed || shizukuBlocked ? colors.glass : aurora.acc1,
            opacity: shizukuBlocked ? 0.6 : 1,
          },
        ]}
      >
        <Text
          style={{
            color: plugin.installed || shizukuBlocked ? colors.textMuted : aurora.onAccent,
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

function InstalledPersonasCard({
  installed,
  busy,
  onUninstall,
}: {
  installed: InstalledPluginSummary[];
  busy: boolean;
  onUninstall: (pluginId: string) => void;
}) {
  const { colors, sizes } = useAurora();
  return (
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
              disabled={busy}
              onPress={() => onUninstall(item.plugin_id)}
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
  );
}

function InstalledStartersCard({
  installedStarters,
  onConfirmUninstall,
}: {
  installedStarters: InstalledStarter[];
  onConfirmUninstall: (pluginId: string) => void;
}) {
  const { colors, sizes } = useAurora();
  return (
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
            style={[styles.pluginRow, { borderColor: colors.glassBorder, backgroundColor: colors.card }]}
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
              onPress={() => onConfirmUninstall(starter.pluginId)}
              hitSlop={10}
              testID={`plugin-remove-${starter.pluginId}`}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${starter.pluginId} starters`}
            >
              <Text style={{ color: colors.text, fontSize: sizes.text }}>Remove</Text>
            </Pressable>
          </View>
        ))
      )}
    </Card>
  );
}

function StarterCatalogCard({
  starterCatalog,
  installedPluginIds,
  connection,
  onInstallStarter,
  onConfirmUninstall,
}: {
  starterCatalog: StarterManifest[];
  installedPluginIds: Set<string>;
  connection: PluginConnection;
  onInstallStarter: (plugin: StarterManifest, conn: PluginConnection) => void;
  onConfirmUninstall: (pluginId: string) => void;
}) {
  const { colors, sizes, aurora } = useAurora();
  return (
    <Card>
      <Label>Starter Packs{starterCatalog.length > 0 ? ` (${starterCatalog.length})` : ''}</Label>
      {starterCatalog.length === 0 ? (
        <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>
          No starter packs in the catalog yet.
        </Text>
      ) : (
        starterCatalog.map((plugin, index) => {
          const isInstalled = installedPluginIds.has(plugin.id);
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
                    {`v${plugin.version} · ${plugin.starter_cards.length} starters`}
                  </Text>
                </View>
                <Pressable
                  onPress={() =>
                    isInstalled ? onConfirmUninstall(plugin.id) : onInstallStarter(plugin, connection)
                  }
                  hitSlop={10}
                  testID={`plugin-toggle-${plugin.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${isInstalled ? 'Uninstall' : 'Install'} ${plugin.name}`}
                >
                  <Text
                    style={{
                      color: isInstalled ? colors.textMuted : aurora.acc1,
                      fontSize: sizes.text,
                      fontWeight: '600',
                    }}
                  >
                    {isInstalled ? 'Uninstall' : 'Install'}
                  </Text>
                </Pressable>
              </View>
              {plugin.starter_cards.map((card, cardIndex) => (
                <View
                  key={card.id ?? `${plugin.id}-${cardIndex}`}
                  style={[styles.starterRow, { borderColor: colors.glassBorder, backgroundColor: colors.card }]}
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
  );
}

export default function PluginsScreen() {
  const router = useRouter();
  const { colors, sizes } = useAurora();
  const apiUrl = useConfigStore((state) => state.apiUrl);
  const apiKey = useConfigStore((state) => state.apiKey);
  const catalog = usePluginStore((s) => s.catalog);
  const installed = usePluginStore((s) => s.installed);
  const starterCatalog = usePluginStore((s) => s.starterCatalog);
  const installedStarters = usePluginStore((s) => s.installedStarters);
  const loading = usePluginStore((s) => s.loading);
  const busyPluginId = usePluginStore((s) => s.busyPluginId);
  const busySkillName = usePluginStore((s) => s.busySkillName);
  const error = usePluginStore((s) => s.error);
  const loadCatalog = usePluginStore((s) => s.loadCatalog);
  const installPlugin = usePluginStore((s) => s.installPlugin);
  const uninstallPlugin = usePluginStore((s) => s.uninstallPlugin);
  const toggleSkill = usePluginStore((s) => s.toggleSkill);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hasShizuku, setHasShizuku] = useState(false);

  useFocusEffect(
    useCallback(() => {
      loadCatalog().catch(() => undefined);
      let active = true;
      void readHasShizuku().then((ready) => {
        if (active) setHasShizuku(ready);
      });
      return () => {
        active = false;
      };
    }, [loadCatalog])
  );

  const handleInstallCatalogPlugin = (plugin: CatalogPlugin) => {
    if (pluginRequiresShizuku(plugin)) {
      if (!hasShizuku) return;
      void installPlugin(plugin.id, undefined, { hasShizuku: true }).catch(() => undefined);
      return;
    }
    void installPlugin(plugin.id).catch(() => undefined);
  };

  const connection: PluginConnection = { apiUrl, apiKey };
  const isBusy = busyPluginId !== null || busySkillName !== null;
  const installedStarterPluginIds = new Set(installedStarters.map((s) => s.pluginId));
  const selectedPlugin = catalog.find((item) => item.id === selectedId) ?? null;

  const confirmStarterUninstall = (pluginId: string) => {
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
      subtitle="Browse and install persona, skill, and suggestion starter plugins."
    >
      {error ? (
        <Card>
          <Text style={{ color: colors.text, fontSize: sizes.sub }}>{error}</Text>
        </Card>
      ) : null}

      {selectedPlugin ? (
        <PluginDetailCard
          plugin={selectedPlugin}
          loading={busyPluginId === selectedPlugin.id}
          disabled={isBusy}
          hasShizuku={hasShizuku}
          onClose={() => setSelectedId(null)}
          onInstall={handleInstallCatalogPlugin}
          onUninstall={(id) => void uninstallPlugin(id).catch(() => undefined)}
          onToggleSkill={(name, enabled) => void toggleSkill(name, enabled).catch(() => undefined)}
          onOpenConnection={() => router.push('/settings/connection')}
          onOpenShizuku={() => router.push('/settings/shizuku')}
          onOpenEnvSettings={(route) => router.push(route as '/settings/cloud-providers')}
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
              busy={isBusy}
              hasShizuku={hasShizuku}
              onSelect={setSelectedId}
              onInstall={handleInstallCatalogPlugin}
              onUninstall={(id) => void uninstallPlugin(id).catch(() => undefined)}
            />
          ))
        )}
      </Card>

      <InstalledPersonasCard
        installed={installed}
        busy={isBusy}
        onUninstall={(id) => void uninstallPlugin(id).catch(() => undefined)}
      />

      <InstalledStartersCard
        installedStarters={installedStarters}
        onConfirmUninstall={confirmStarterUninstall}
      />

      <StarterCatalogCard
        starterCatalog={starterCatalog}
        installedPluginIds={installedStarterPluginIds}
        connection={connection}
        onInstallStarter={(plugin, conn) => void installPlugin(plugin, conn)}
        onConfirmUninstall={confirmStarterUninstall}
      />
    </AuroraScreen>
  );
}

const styles = StyleSheet.create({
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  title: {
    fontWeight: '700',
  },
  rowBody: {
    flex: 1,
    marginRight: 10,
  },
  pluginRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginTop: 8,
  },
  agentRow: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    marginTop: 6,
  },
  promptPreview: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 8,
    marginTop: 8,
    lineHeight: 16,
  },
  badgeButton: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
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
  scopeChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
    marginBottom: 8,
  },
  connectLink: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 8,
    alignSelf: 'flex-start',
  },
});

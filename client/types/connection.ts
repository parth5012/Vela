export type ConnectionMode = 'server' | 'local' | 'cloud';

export const DEFAULT_CONNECTION_MODE: ConnectionMode = 'server';

export function resolveConnectionMode(
  stored: ConnectionMode | null | undefined,
  appDefault: ConnectionMode = DEFAULT_CONNECTION_MODE,
): ConnectionMode {
  return stored ?? appDefault;
}

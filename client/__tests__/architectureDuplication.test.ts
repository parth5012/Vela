import fs from 'fs';
import path from 'path';

/**
 * Anti-regression guard for canonical implementations (ADR-0006 follow-up).
 * Same-semantics helpers must have exactly one authoritative declaration;
 * local copies drift silently and multiply the places a rule must be changed.
 */

const CLIENT_ROOT = path.resolve(__dirname, '..');
const SOURCE_DIRS = ['app', 'components', 'store', 'utils', 'db', 'hooks', 'modules', 'types'];

function sourceFiles(dir: string): string[] {
  const absolute = path.join(CLIENT_ROOT, dir);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(absolute, entry.name);
    if (entry.isDirectory()) return sourceFiles(path.join(dir, entry.name));
    return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)
      ? [path.join(dir, entry.name).split(path.sep).join('/')]
      : [];
  });
}

function productionSources(): string[] {
  return SOURCE_DIRS.flatMap((dir) => sourceFiles(dir));
}

function declarations(symbol: string): string[] {
  const pattern = new RegExp(
    `(?:export\\s+)?(?:async\\s+)?function\\s+${symbol}\\s*\\(|(?:export\\s+)?const\\s+${symbol}\\s*=`,
    'm',
  );
  return sourceFiles('')
    .filter((file) => {
      const text = fs.readFileSync(path.join(CLIENT_ROOT, file), 'utf8');
      return pattern.test(text);
    })
    .sort();
}

describe('canonical implementation guards', () => {
  it('has a single formatTimestamp implementation', () => {
    expect(declarations('formatTimestamp')).toEqual(['utils/date.ts']);
  });

  it('has a single normalizeBaseUrl implementation', () => {
    expect(declarations('normalizeBaseUrl')).toEqual(['utils/url.ts']);
  });

  it('has a single WebView height-reporting implementation', () => {
    expect(declarations('sendHeight')).toEqual(['utils/webViewBridge.ts']);
  });

  it('has a single script-load error handler', () => {
    expect(declarations('handleScriptError')).toEqual(['utils/webViewBridge.ts']);
  });

  it('has a single monotonic clock helper', () => {
    expect(declarations('nowMs')).toEqual(['utils/monotonicClock.ts']);
  });

  it('has a single fetch-with-timeout helper', () => {
    expect(declarations('fetchWithTimeout')).toEqual(['utils/fetchWithTimeout.ts']);
  });

  it('reads EXPO_PUBLIC_E2E only in the canonical config module', () => {
    const readers = productionSources().filter((file) =>
      fs.readFileSync(path.join(CLIENT_ROOT, file), 'utf8').includes('process.env.EXPO_PUBLIC_E2E'),
    );
    expect(readers).toEqual(['utils/e2eConfig.ts']);
  });

  it('has a single UUID v4 generator', () => {
    const template = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
    const owners = productionSources().filter((file) =>
      fs.readFileSync(path.join(CLIENT_ROOT, file), 'utf8').includes(template),
    );
    expect(owners).toEqual(['utils/uuid.ts']);
  });
});

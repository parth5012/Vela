import fs from 'fs';
import path from 'path';

/**
 * Enforceable cycle budget (ADR-0009). The workspace already contains one
 * deliberately documented bidirectional hydration path between the chat store,
 * its SQLite repository, and the stream controller. It is approved as a single
 * exception; any new or widened cycle fails this test.
 */

const CLIENT_ROOT = path.resolve(__dirname, '..');
const SOURCE_DIRS = ['app', 'components', 'store', 'utils', 'db', 'hooks', 'modules', 'types'];

const APPROVED_CYCLE = [
  'db/chatRepository.ts',
  'store/useChatStore.ts',
  'utils/streamController.ts',
];

const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]|require\(\s*['"](\.[^'"]+)['"]\s*\)|import\(\s*['"](\.[^'"]+)['"]\s*\)/g;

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

function resolveSpec(fromFile: string, spec: string): string | null {
  const base = path.resolve(CLIENT_ROOT, path.dirname(fromFile), spec);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.relative(CLIENT_ROOT, candidate).split(path.sep).join('/');
    }
  }
  return null;
}

function buildGraph(): Record<string, string[]> {
  const files = SOURCE_DIRS.flatMap((dir) => sourceFiles(dir));
  const known = new Set(files);
  const graph: Record<string, string[]> = {};
  for (const file of files) {
    const text = fs.readFileSync(path.join(CLIENT_ROOT, file), 'utf8');
    const deps = new Set<string>();
    for (const match of text.matchAll(IMPORT_RE)) {
      const spec = match[1] || match[2] || match[3];
      const resolved = resolveSpec(file, spec);
      if (resolved && known.has(resolved)) deps.add(resolved);
    }
    graph[file] = [...deps].sort();
  }
  return graph;
}

function stronglyConnectedComponents(graph: Record<string, string[]>): string[][] {
  let index = 0;
  const indices: Record<string, number> = {};
  const low: Record<string, number> = {};
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];

  const visit = (node: string) => {
    indices[node] = low[node] = index++;
    stack.push(node);
    onStack.add(node);
    for (const next of graph[node] ?? []) {
      if (!(next in graph)) continue;
      if (!(next in indices)) {
        visit(next);
        low[node] = Math.min(low[node], low[next]);
      } else if (onStack.has(next)) {
        low[node] = Math.min(low[node], indices[next]);
      }
    }
    if (low[node] === indices[node]) {
      const component: string[] = [];
      let popped: string;
      do {
        popped = stack.pop()!;
        onStack.delete(popped);
        component.push(popped);
      } while (popped !== node);
      components.push(component.sort());
    }
  };

  for (const node of Object.keys(graph)) {
    if (!(node in indices)) visit(node);
  }
  return components.filter((c) => c.length > 1).sort((a, b) => a[0].localeCompare(b[0]));
}

describe('approved cycle budget', () => {
  it('contains exactly the approved chat-hydration cycle and no others', () => {
    expect(stronglyConnectedComponents(buildGraph())).toEqual([APPROVED_CYCLE]);
  });
});

/**
 * WF-447-05 design-lint guardrail tests.
 *
 * Runs scripts/design-lint.mjs as a child process against the deliberately-bad
 * fixture tree in __tests__/fixtures/design-lint (the real scan never sees
 * __tests__) and asserts the expected error/warn counts, allowlist
 * suppression, --strict flag behavior, and the reason-required allowlist rule.
 * The final suite runs the lint against the real client tree: the repo itself
 * must be clean — the DoD "design:lint passes on the repo" encoded as a test.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLIENT_ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(CLIENT_ROOT, 'scripts', 'design-lint.mjs');
const FIXTURE_ROOT = path.join(CLIENT_ROOT, '__tests__', 'fixtures', 'design-lint');
const FIXTURE_ALLOWLIST = path.join(FIXTURE_ROOT, 'allowlist.json');
const FIXTURE_ALLOWLIST_NO_REASON = path.join(FIXTURE_ROOT, 'allowlist-no-reason.json');

interface Finding {
  rule: string;
  severity: string;
  file: string;
  line: number;
  message: string;
}

interface LintReport {
  root: string;
  strict?: boolean;
  filesScanned: number;
  errors: Finding[];
  warnings: Finding[];
  allowlist: { invalid: string[]; unused: string[]; suppressed: number };
  summary: { errors: number; warnings: number };
}

interface LintResult {
  status: number;
  report: LintReport | null;
  output: string;
}

function runLint(opts: { root?: string; allowlist?: string; strict?: boolean } = {}): LintResult {
  const args = [SCRIPT, '--json'];
  if (opts.root) args.push('--root', opts.root);
  if (opts.allowlist) args.push('--allowlist', opts.allowlist);
  if (opts.strict) args.push('--strict');
  const res = spawnSync('node', args, { encoding: 'utf8' });
  let report: LintReport | null = null;
  try {
    report = JSON.parse(res.stdout) as LintReport;
  } catch {
    // Non-JSON output (crash) — surfaced via assertions on output.
  }
  return { status: res.status ?? -1, report, output: `${res.stdout}\n${res.stderr}` };
}

const count = (list: Finding[], rule: string): number =>
  list.filter((f) => f.rule === rule).length;

const countInFile = (list: Finding[], file: string, rule: string): number =>
  list.filter((f) => f.file === file && f.rule === rule).length;

describe('design-lint fixtures (WF-447-05)', () => {
  it('reports every refuse-list error with the expected per-rule counts', () => {
    const { status, report } = runLint({ root: FIXTURE_ROOT });
    expect(report).not.toBeNull();
    expect(status).toBe(1);
    expect(report!.summary.errors).toBe(14);
    expect(count(report!.errors, 'no-pure-black-background')).toBe(1);
    expect(count(report!.errors, 'no-black-shadow')).toBe(1);
    expect(count(report!.errors, 'no-pure-black-anywhere')).toBe(4);
    expect(count(report!.errors, 'no-neon-glow-text')).toBe(1);
    expect(count(report!.errors, 'no-gradient-text')).toBe(1);
    expect(count(report!.errors, 'no-ease-in')).toBe(3);
    expect(count(report!.errors, 'no-transition-all')).toBe(1);
    expect(count(report!.errors, 'no-native-driver-false')).toBe(2);
    expect(countInFile(report!.errors, 'app/HardenedCases.tsx', 'no-native-driver-false')).toBe(1);
    expect(countInFile(report!.errors, 'app/HardenedCases.tsx', 'no-gradient-text')).toBe(0);
    expect(countInFile(report!.errors, 'app/HardenedCases.tsx', 'no-neon-glow-text')).toBe(0);
  });

  it('reports the expected warn counts without failing on them', () => {
    const { report } = runLint({ root: FIXTURE_ROOT });
    expect(report!.summary.warnings).toBe(25);
    expect(count(report!.warnings, 'copy-filler-verb')).toBe(4);
    expect(count(report!.warnings, 'copy-em-dash')).toBe(2);
    expect(count(report!.warnings, 'emoji-standalone-label')).toBe(1);
    expect(count(report!.warnings, 'left-border-overkill')).toBe(1);
    expect(countInFile(report!.warnings, 'app/PureBlack.tsx', 'no-raw-shadow-literal')).toBe(2);
    expect(
      countInFile(report!.warnings, 'app/ElevationAndShadows.tsx', 'no-raw-shadow-literal')
    ).toBe(2);
    expect(
      countInFile(report!.warnings, 'app/ElevationAndShadows.tsx', 'no-off-scale-elevation')
    ).toBe(3);
    expect(countInFile(report!.warnings, 'app/HardenedCases.tsx', 'no-off-scale-elevation')).toBe(1);
    expect(countInFile(report!.warnings, 'app/HardenedCases.tsx', 'copy-filler-verb')).toBe(2);
    expect(countInFile(report!.warnings, 'app/HardenedCases.tsx', 'copy-em-dash')).toBe(1);
    expect(countInFile(report!.warnings, 'app/HardenedCases.tsx', 'copy-en-dash-sentence')).toBe(1);
    expect(countInFile(report!.warnings, 'app/HardenedCases.tsx', 'copy-emoji-in-label')).toBe(1);
    expect(
      countInFile(report!.warnings, 'app/NativeDriverAndDuration.tsx', 'no-long-animation-duration')
    ).toBe(1);
    expect(countInFile(report!.warnings, 'app/CopyExtended.tsx', 'copy-emoji-in-label')).toBe(2);
    expect(countInFile(report!.warnings, 'app/CopyExtended.tsx', 'copy-en-dash-sentence')).toBe(1);
    expect(
      countInFile(report!.warnings, 'app/CopyExtended.tsx', 'no-fabricated-metric-precision')
    ).toBe(3);
  });

  it('keeps negative cases clean across all new rules', () => {
    const { report } = runLint({ root: FIXTURE_ROOT });
    const all = [...report!.errors, ...report!.warnings];

    expect(countInFile(all, 'app/PureBlackAnywhere.tsx', 'no-pure-black-anywhere')).toBe(4);
    expect(all.filter((f) => f.file === 'app/PureBlackAnywhere.tsx')).toHaveLength(4);

    expect(
      countInFile(all, 'app/ElevationAndShadows.tsx', 'no-off-scale-elevation')
    ).toBe(3);
    expect(
      countInFile(all, 'app/ElevationAndShadows.tsx', 'no-raw-shadow-literal')
    ).toBe(2);

    expect(
      countInFile(all, 'app/NativeDriverAndDuration.tsx', 'no-native-driver-false')
    ).toBe(1);
    expect(
      countInFile(all, 'app/NativeDriverAndDuration.tsx', 'no-long-animation-duration')
    ).toBe(1);

    expect(countInFile(all, 'app/CopyExtended.tsx', 'copy-emoji-in-label')).toBe(2);
    expect(countInFile(all, 'app/CopyExtended.tsx', 'copy-en-dash-sentence')).toBe(1);
    expect(countInFile(all, 'app/CopyExtended.tsx', 'no-fabricated-metric-precision')).toBe(3);
  });

  it('never fires on comments and exempts utils/theme.ts from no-raw-shadow-literal', () => {
    const { report } = runLint({ root: FIXTURE_ROOT });
    const themeFindings = [...report!.errors, ...report!.warnings].filter(
      (f) => f.file === 'utils/theme.ts'
    );
    expect(themeFindings).toEqual([]);
  });

  it('exempts utils/elevation.ts from no-raw-shadow-literal', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'design-lint-elev-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'app'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'utils'), { recursive: true });
      const shadowLiteral = "export const shadow = { shadowColor: '#1D1B20' };\n";
      fs.writeFileSync(path.join(tmpRoot, 'app', 'Shadowy.tsx'), shadowLiteral, 'utf8');
      fs.writeFileSync(path.join(tmpRoot, 'utils', 'elevation.ts'), shadowLiteral, 'utf8');
      fs.writeFileSync(
        path.join(tmpRoot, 'app', 'Clean.tsx'),
        "export const clean = { color: '#1D1B20', elevation: 2 };\n",
        'utf8'
      );
      const { status, report } = runLint({ root: tmpRoot });
      const shadowFindings = [...report!.errors, ...report!.warnings].filter(
        (f) => f.rule === 'no-raw-shadow-literal'
      );
      expect(shadowFindings.map((f) => f.file)).toEqual(['app/Shadowy.tsx']);
      expect(status).toBe(0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('exits clean once every error is allowlisted with a reason, warnings intact', () => {
    const { status, report } = runLint({
      root: FIXTURE_ROOT,
      allowlist: FIXTURE_ALLOWLIST,
    });
    expect(status).toBe(0);
    expect(report!.summary.errors).toBe(0);
    expect(report!.summary.warnings).toBe(25);
    expect(report!.allowlist.suppressed).toBe(14);
    expect(report!.allowlist.invalid).toEqual([]);
    expect(report!.allowlist.unused).toEqual([]);
  });

  it('supports allowlist suppression for warning rules with a documented reason', () => {
    const tmpAllowlist = path.join(os.tmpdir(), `design-lint-warn-${Date.now()}.json`);
    fs.writeFileSync(
      tmpAllowlist,
      JSON.stringify([
        ...JSON.parse(fs.readFileSync(FIXTURE_ALLOWLIST, 'utf8')),
        {
          file: 'app/CopyExtended.tsx',
          rule: 'copy-emoji-in-label',
          reason: 'test allowlist suppression of warning rules',
        },
        {
          file: 'app/CopyExtended.tsx',
          rule: 'copy-en-dash-sentence',
          reason: 'test allowlist suppression of warning rules',
        },
        {
          file: 'app/CopyExtended.tsx',
          rule: 'no-fabricated-metric-precision',
          reason: 'test allowlist suppression of warning rules',
        },
      ]),
      'utf8'
    );
    try {
      const { status, report } = runLint({
        root: FIXTURE_ROOT,
        allowlist: tmpAllowlist,
      });
      expect(status).toBe(0);
      expect(report!.summary.errors).toBe(0);
      expect(report!.summary.warnings).toBe(19);
      expect(report!.allowlist.suppressed).toBe(20);
    } finally {
      fs.rmSync(tmpAllowlist, { force: true });
    }
  });

  it('fails with exit code 1 under --strict when warnings remain even with zero errors', () => {
    const { status, report } = runLint({
      root: FIXTURE_ROOT,
      allowlist: FIXTURE_ALLOWLIST,
      strict: true,
    });
    expect(status).toBe(1);
    expect(report!.strict).toBe(true);
    expect(report!.summary.errors).toBe(0);
    expect(report!.summary.warnings).toBe(25);
  });

  it('fails the lint when an allowlist entry has no reason', () => {
    const { status, report, output } = runLint({
      root: FIXTURE_ROOT,
      allowlist: FIXTURE_ALLOWLIST_NO_REASON,
    });
    expect(status).toBe(1);
    expect(report!.allowlist.invalid.length).toBeGreaterThan(0);
    expect(report!.allowlist.invalid[0]).toMatch(/missing a "reason"/);
    expect(output).toMatch(/missing a "reason"/);
  });

  it('fails with exit code 1 when an allowlist entry is unused', () => {
    const tmpAllowlist = path.join(os.tmpdir(), `design-lint-unused-${Date.now()}.json`);
    fs.writeFileSync(
      tmpAllowlist,
      JSON.stringify([
        ...JSON.parse(fs.readFileSync(FIXTURE_ALLOWLIST, 'utf8')),
        {
          file: 'app/Copy.tsx',
          rule: 'no-pure-black-background',
          reason: 'stale entry that matches nothing',
        },
      ]),
      'utf8'
    );
    try {
      const { status, report } = runLint({
        root: FIXTURE_ROOT,
        allowlist: tmpAllowlist,
      });
      expect(status).toBe(1);
      expect(report!.allowlist.unused).toEqual(['app/Copy.tsx (no-pure-black-background)']);
    } finally {
      fs.rmSync(tmpAllowlist, { force: true });
    }
  });
});

describe('design-lint on the real client tree (WF-447-05)', () => {
  it('passes on the repo: zero error-level findings, no allowlist problems', () => {
    const { status, report } = runLint({ root: CLIENT_ROOT });
    expect(report).not.toBeNull();
    expect(report!.filesScanned).toBeGreaterThan(0);
    expect(report!.errors).toEqual([]);
    expect(report!.allowlist.invalid).toEqual([]);
    expect(report!.allowlist.unused).toEqual([]);
    expect(status).toBe(0);
  });

  it('never scans __tests__ — fixtures stay out of real runs', () => {
    const { report } = runLint({ root: CLIENT_ROOT });
    const scannedFiles = [...report!.errors, ...report!.warnings].map((f) => f.file);
    expect(scannedFiles.some((f) => f.includes('__tests__'))).toBe(false);
  });
});

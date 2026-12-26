/**
 * Diagram Staleness Detection
 *
 * Computes structural signals (dependency names, function files, src dirs, and
 * infrastructure: worker folders, wrangler.toml, Dockerfile, CI workflows) for each
 * diagrammed project and compares them with the repo's state when the diagram was
 * last edited. Any difference flags the diagram stale until the diagram is updated.
 *
 * Run: npx tsx src/diagramSignals.ts [--previous <last run's diagram-signals.json>]
 * Environment: GITHUB_TOKEN, GITHUB_USERNAME (same as indexBuilder)
 */

import * as fs from 'fs/promises';
import { readdirSync, readFileSync } from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { Octokit } from '@octokit/rest';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load env fallback (same pattern as indexBuilder)
function loadEnvFallback(): void {
  const envPaths = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../mcp-server/.env'),
  ];
  for (const envPath of envPaths) {
    try {
      const content = readFileSync(envPath, 'utf-8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIndex = trimmed.indexOf('=');
        if (eqIndex === -1) continue;
        const key = trimmed.slice(0, eqIndex).trim();
        const value = trimmed.slice(eqIndex + 1).trim();
        if (!process.env[key]) {
          process.env[key] = value;
        }
      }
    } catch {
      // File doesn't exist, skip
    }
  }
}

loadEnvFallback();

/**
 * Diagram id -> GitHub repo name and the diagram's own `updated:` date, read from
 * wiki/diagrams/<id>-flow.md frontmatter (`source_repo`, `updated`).
 * Not hardcoded: private repos' diagrams live only in the private content repo (overlaid into wiki/
 * before this runs in CI), and their names must not appear in this public repo or its CI logs.
 */
function loadDiagramRepos(): Record<string, { repo: string; updated: string }> {
  const wikiDir = process.env.WIKI_DIR || path.resolve(process.cwd(), '..', 'wiki');
  const diagramsDir = path.join(wikiDir, 'diagrams');
  const repos: Record<string, { repo: string; updated: string }> = {};
  let files: string[] = [];
  try {
    files = readdirSync(diagramsDir).filter(f => f.endsWith('-flow.md'));
  } catch {
    return repos;
  }
  for (const file of files) {
    const text = readFileSync(path.join(diagramsDir, file), 'utf-8');
    const fm = text.startsWith('---') ? text.split('---')[1] : '';
    const m = fm.match(/^source_repo:\s*"?([^"\n]+)"?\s*$/m);
    const u = fm.match(/^updated:\s*['"]?([0-9]{4}-[0-9]{2}-[0-9]{2})/m);
    if (m) repos[file.replace(/-flow\.md$/, '')] = { repo: m[1].trim(), updated: u?.[1] ?? '' };
  }
  return repos;
}

/** What a diagram depends on, one hash per signal. */
export type Signals = Record<string, string>;

export interface SignalEntry {
  /** True while any signal differs from the baseline. Cleared only by updating the diagram. */
  stale: boolean;
  /** Signal names that differ from the baseline (deps, functions, srcDirs, infra). */
  changed: string[];
  /** The diagram's `updated:` date when the baseline was taken. */
  baselineFrom: string;
  /** Signals as they were when the diagram was last updated. */
  baseline: Signals;
  lastChecked: string;
}

type SignalsFile = Record<string, SignalEntry>;

/**
 * The next entry for one diagram. The baseline is the repo's state when the
 * diagram was last edited (its `updated:` date): editing the diagram resets it,
 * nothing else does. So a flag stays up until someone looks at the diagram,
 * instead of clearing itself the next night. An entry from the old format (or
 * none) starts a baseline and is not flagged. Pure.
 */
export function nextEntry(prev: Partial<SignalEntry> | undefined, current: Signals, diagramUpdated: string, now: string): SignalEntry {
  const fresh = !prev?.baseline || prev.baselineFrom !== diagramUpdated;
  const baseline = fresh ? current : { ...current, ...prev!.baseline };
  // A signal new to this version (absent from an old baseline) joins it unflagged.
  const changed = Object.keys(current).filter(k => baseline[k] !== current[k]).sort();
  return { stale: changed.length > 0, changed, baselineFrom: diagramUpdated, baseline, lastChecked: now };
}

function hash(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 12);
}

async function fetchPackageJsonDeps(octokit: Octokit, owner: string, repo: string): Promise<string> {
  try {
    const { data } = await octokit.repos.getContent({ owner, repo, path: 'package.json' });
    if ('content' in data && data.content) {
      const pkg = JSON.parse(Buffer.from(data.content, 'base64').toString('utf-8'));
      const depNames = [...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {})].sort();
      return hash(depNames.join(','));
    }
  } catch {
    // No package.json or error
  }
  return hash('');
}

/** Entries of a folder (name + blob sha), or [] if it doesn't exist. */
async function listDir(octokit: Octokit, owner: string, repo: string, dirPath: string): Promise<{ name: string; sha: string; type: string }[]> {
  try {
    const { data } = await octokit.repos.getContent({ owner, repo, path: dirPath });
    if (Array.isArray(data)) return data.map(f => ({ name: f.name, sha: f.sha, type: f.type }));
  } catch {
    // Directory doesn't exist
  }
  return [];
}

const names = (entries: { name: string }[]) => hash(entries.map(e => e.name).sort().join(','));

/**
 * Infrastructure a diagram usually draws: Cloudflare Workers (worker or workers-* folders,
 * wrangler.toml), a Dockerfile (Cloud Run) and CI workflows. Config files count
 * by content (their blob sha), folders by their file names.
 */
async function fetchInfra(octokit: Octokit, owner: string, repo: string): Promise<string> {
  const root = await listDir(octokit, owner, repo, '');
  const parts: string[] = [];
  for (const e of root.sort((a, b) => a.name.localeCompare(b.name))) {
    if (/^(wrangler\.toml|wrangler\.jsonc?|Dockerfile|cloudbuild\.ya?ml|app\.ya?ml)$/i.test(e.name)) parts.push(`${e.name}:${e.sha}`);
    if (e.type === 'dir' && /^workers?([-_].*)?$/i.test(e.name)) {
      parts.push(`${e.name}/:${names(await listDir(octokit, owner, repo, e.name))}`);
    }
  }
  parts.push(`workflows:${names(await listDir(octokit, owner, repo, '.github/workflows'))}`);
  return hash(parts.join('|'));
}

function getArg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
  const GITHUB_USERNAME = process.env.GITHUB_USERNAME;

  if (!GITHUB_TOKEN || !GITHUB_USERNAME) {
    console.log('Skipping diagram signals: GITHUB_TOKEN or GITHUB_USERNAME not set');
    return;
  }

  const DIAGRAM_REPOS = loadDiagramRepos();
  const octokit = new Octokit({ auth: GITHUB_TOKEN });
  const outputPath = path.resolve(__dirname, '../public/data/diagram-signals.json');
  // Last run's file. In CI, public/data starts empty, so the workflow passes the copy in the
  // private content repo; without it every run had no history and nothing could be flagged.
  const previousPath = getArg('previous') ?? outputPath;

  let existing: SignalsFile = {};
  try {
    existing = JSON.parse(await fs.readFile(previousPath, 'utf-8'));
  } catch {
    console.log('No previous diagram signals: taking a baseline for every diagram.');
  }

  const signals: SignalsFile = {};
  const now = new Date().toISOString();
  console.log('Computing diagram staleness signals...');

  // Logs use a counter, not repo names: CI logs for this public repo are public.
  let n = 0;
  let failed = 0;
  const total = Object.keys(DIAGRAM_REPOS).length;
  for (const [id, { repo, updated }] of Object.entries(DIAGRAM_REPOS)) {
    n++;
    try {
      const current: Signals = {
        deps: await fetchPackageJsonDeps(octokit, GITHUB_USERNAME, repo),
        functions: names(await listDir(octokit, GITHUB_USERNAME, repo, 'netlify/functions')),
        srcDirs: names(await listDir(octokit, GITHUB_USERNAME, repo, 'src')),
        infra: await fetchInfra(octokit, GITHUB_USERNAME, repo),
      };
      signals[id] = nextEntry(existing[id], current, updated, now);
      const e = signals[id];
      console.log(`  diagram ${n}/${total}${e.stale ? ` [STALE: ${e.changed.join(', ')}]` : ''}`);
    } catch {
      failed++;
      console.warn(`  diagram ${n}/${total}: error fetching signals`);
      // Keep the previous entry (and its flag) if the fetch fails.
      if (existing[id]) signals[id] = { ...existing[id], lastChecked: now };
    }
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, JSON.stringify(signals, null, 2));
  console.log(`\nSignals written to ${outputPath}`);

  const staleCount = Object.values(signals).filter(s => s.stale).length;
  console.log(staleCount > 0
    ? `${staleCount} of ${total} diagram(s) changed since they were last updated.`
    : `All ${total} diagrams match their repos as of their last update.`);
  // A silent pass is how a wrong diagram went unnoticed: make failures visible.
  if (failed) console.log(`::warning::${failed} of ${total} diagram signal fetches failed`);
}

if (process.argv[1] && /diagramSignals\.(ts|js)$/.test(process.argv[1])) {
  main().catch(err => {
    console.error('Diagram signals failed:', err);
    process.exit(1);
  });
}

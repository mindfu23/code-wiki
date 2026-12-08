/**
 * Copies Watchtower's latest findings into the private content repo, so code-wiki
 * can say whether each app is up: a "Live status" line on each status page
 * (buildStatusDigest.ts) and a `live` field in the MCP `project_health` tool.
 *
 * Watchtower (a private repo) checks every live app hourly and commits
 * `state/state.json`; `registry.json` maps each check to its app's repo. This
 * reads both through the GitHub API and writes one small JSON file keyed by
 * lower-cased repo name. The file holds no run time, so it only changes when a
 * status does.
 *
 * Usage:
 *   npm run build:watchtower -- --out /tmp/private-content/data/watchtower-status.json
 *   Optional: --repo <name> (default watchtower, or WATCHTOWER_REPO)
 *
 * Env vars: GITHUB_TOKEN (must read the private watchtower repo; the workflow's
 * REPO_ACCESS_TOKEN does), GITHUB_USERNAME.
 *
 * Failure: exits non-zero without writing, so a bad run never replaces good data.
 * Logs name no repos (this repo's Actions logs are public).
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { Octokit } from '@octokit/rest';
import { errMsg } from './ciLog.js';

interface WtApp { name: string; repo?: string; url: string }
interface WtCheck { status: string; since: string; detail: string; repos?: string[] }

export interface LiveApp {
  /** Watchtower's check name for the app. */
  check: string;
  url: string;
  status: string;
  /** Date (YYYY-MM-DD) the current status started. */
  since: string;
  detail: string;
}
export interface LiveModel { id: string; status: string; detail: string }

export interface WatchtowerStatus {
  /** Lower-cased repo name → the app checks for it (usually one). */
  apps: Record<string, LiveApp[]>;
  /** Lower-cased repo name → model ids in its code that are retired or shutting down. */
  models: Record<string, LiveModel[]>;
}

const NOT_OK_MODEL = ['down', 'unhealthy', 'degraded'];

/** Pure: joins Watchtower's registry and state into per-repo status. */
export function summarizeWatchtower(registry: { apps?: WtApp[] }, state: { checks?: Record<string, WtCheck> }): WatchtowerStatus {
  const checks = state.checks ?? {};
  const apps: WatchtowerStatus['apps'] = {};
  for (const a of registry.apps ?? []) {
    const c = checks[a.name];
    if (!c) continue;
    const key = (a.repo ?? a.name).toLowerCase();
    (apps[key] ??= []).push({ check: a.name, url: a.url, status: c.status, since: c.since.slice(0, 10), detail: c.detail });
  }
  const models: WatchtowerStatus['models'] = {};
  for (const [name, c] of Object.entries(checks)) {
    if (!name.startsWith('model:') || !NOT_OK_MODEL.includes(c.status) || !c.repos?.length) continue;
    for (const repo of c.repos) {
      (models[repo.toLowerCase()] ??= []).push({ id: name.slice(6), status: c.status, detail: c.detail });
    }
  }
  // Stable order, so the file only changes when a finding does.
  const sorted = <T>(o: Record<string, T[]>, by: (x: T) => string) =>
    Object.fromEntries(Object.keys(o).sort().map(k => [k, [...o[k]].sort((x, y) => by(x).localeCompare(by(y)))]));
  return { apps: sorted(apps, x => x.check), models: sorted(models, x => x.id) };
}

/** One line for a status page, or null when Watchtower doesn't watch the repo. */
export function liveStatusLine(s: WatchtowerStatus | null, repo: string): string | null {
  if (!s) return null;
  const key = repo.toLowerCase();
  const apps = s.apps[key] ?? [];
  const models = s.models[key] ?? [];
  if (!apps.length && !models.length) return null;
  const parts = apps.map(a => `**${a.status}** since ${a.since}${a.detail ? ` (${a.detail})` : ''}${apps.length > 1 ? ` [${a.check}]` : ''}`);
  let line = `**Live status (Watchtower, hourly):** ${parts.length ? parts.join('; ') : 'not watched as an app'}.`;
  if (models.length) line += ` Retired or shutting-down model ids in its code: ${models.map(m => `\`${m.id}\``).join(', ')}.`;
  return line;
}

/** Reads the file the nightly job writes; null when it's missing or unreadable. */
export async function readWatchtowerStatus(file: string | undefined): Promise<WatchtowerStatus | null> {
  if (!file) return null;
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf-8')) as WatchtowerStatus;
    return raw && typeof raw.apps === 'object' && typeof raw.models === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function getArg(name: string, fallback?: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  if (fallback !== undefined) return fallback;
  console.error(`Missing required argument: --${name}`);
  process.exit(1);
}

async function main() {
  const out = getArg('out');
  const repo = getArg('repo', process.env.WATCHTOWER_REPO || 'watchtower');
  const owner = process.env.GITHUB_USERNAME;
  const token = process.env.GITHUB_TOKEN;
  if (!owner || !token) {
    console.error('GITHUB_USERNAME and GITHUB_TOKEN are required.');
    process.exit(1);
  }
  const octokit = new Octokit({ auth: token });
  const read = async (p: string) => {
    const res = await octokit.repos.getContent({ owner, repo, path: p, mediaType: { format: 'raw' } });
    return JSON.parse(res.data as unknown as string);
  };
  let status: WatchtowerStatus;
  try {
    status = summarizeWatchtower(await read('registry.json'), await read('state/state.json'));
  } catch (err) {
    console.error(`Could not read Watchtower's registry or state: ${errMsg(err)}`);
    process.exit(1);
  }
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, JSON.stringify(status, null, 1) + '\n', 'utf-8');
  const n = Object.values(status.apps).flat();
  console.log(`Wrote Watchtower status: ${n.length} app checks (${n.filter(a => a.status !== 'healthy' && a.status !== 'no-health').length} need attention), ` +
    `${Object.keys(status.models).length} repos with retired model ids.`);
}

if (process.argv[1] && /buildWatchtowerStatus\.(ts|js)$/.test(process.argv[1])) {
  main().catch(err => {
    console.error(`Fatal: ${errMsg(err)}`);
    process.exit(1);
  });
}

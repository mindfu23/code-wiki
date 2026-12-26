/**
 * Watchtower's latest findings per repo, as the nightly job writes them
 * (web/src/buildWatchtowerStatus.ts) to the private content repo:
 * <privateWikiDirectory>/../data/watchtower-status.json, or WATCHTOWER_STATUS_FILE.
 *
 * Read on every call (small file), so a pulled update shows without a restart.
 * Missing or unreadable file = null, and project_health simply has no `live` field.
 */

import * as fs from 'fs';
import * as path from 'path';
import { logger } from './logger.js';

export interface LiveApp { check: string; url: string; status: string; since: string; detail: string }
export interface LiveModel { id: string; status: string; detail: string }
export interface WatchtowerStatus {
  apps: Record<string, LiveApp[]>;
  models: Record<string, LiveModel[]>;
}

export function watchtowerStatusPath(config: { privateWikiDirectory?: string }): string | null {
  if (process.env.WATCHTOWER_STATUS_FILE) return process.env.WATCHTOWER_STATUS_FILE;
  if (!config.privateWikiDirectory) return null;
  return path.join(config.privateWikiDirectory, '..', 'data', 'watchtower-status.json');
}

export function loadWatchtowerStatus(config: { privateWikiDirectory?: string }): WatchtowerStatus | null {
  const file = watchtowerStatusPath(config);
  if (!file || !fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw.apps === 'object' && typeof raw.models === 'object') return raw as WatchtowerStatus;
  } catch (err) {
    logger.warn('WatchtowerStatus', `Cannot parse ${file}: ${(err as Error).message}`);
  }
  return null;
}

/**
 * The `live` field for one project: its app checks and any retired model ids
 * in its code, or undefined when Watchtower doesn't watch it.
 */
export function liveFor(s: WatchtowerStatus | null, name: string | undefined):
  { apps: LiveApp[]; retiredModels: LiveModel[] } | undefined {
  if (!s || !name) return undefined;
  const key = name.toLowerCase();
  const apps = s.apps[key] ?? [];
  const retiredModels = s.models[key] ?? [];
  return apps.length || retiredModels.length ? { apps, retiredModels } : undefined;
}

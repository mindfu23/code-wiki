// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadWatchtowerStatus, liveFor } from '../dist/utils/watchtowerStatus.js';

test('reads data/watchtower-status.json beside the private wiki and maps by repo, case-insensitively', () => {
  const root = mkdtempSync(join(tmpdir(), 'wt-'));
  mkdirSync(join(root, 'wiki'));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'watchtower-status.json'), JSON.stringify({
    apps: { appone: [{ check: 'app-one-site', url: 'https://x', status: 'healthy', since: '2026-11-01', detail: 'ok' }] },
    models: { appone: [{ id: 'o3-mini', status: 'degraded', detail: 'retired' }] },
  }));
  const s = loadWatchtowerStatus({ privateWikiDirectory: join(root, 'wiki') });
  assert.equal(liveFor(s, 'AppOne').apps[0].status, 'healthy');
  assert.equal(liveFor(s, 'AppOne').retiredModels[0].id, 'o3-mini');
  assert.equal(liveFor(s, 'Unwatched'), undefined);
});

test('a missing file means no live data, not an error', () => {
  assert.equal(loadWatchtowerStatus({ privateWikiDirectory: join(tmpdir(), 'nope-wt', 'wiki') }), null);
  assert.equal(liveFor(null, 'x'), undefined);
});

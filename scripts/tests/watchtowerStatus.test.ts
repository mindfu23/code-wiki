// Watchtower findings copied into code-wiki (web/src/buildWatchtowerStatus.ts).
// Run: npx tsx --test scripts/tests/watchtowerStatus.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeWatchtower, liveStatusLine } from '../../web/src/buildWatchtowerStatus.js';

const registry = { apps: [
  { name: 'app-one-site', repo: 'AppOne', url: 'https://app-one-site.netlify.app' },
  { name: 'apptwo', url: 'https://apptwo.netlify.app' },
  { name: 'gone', url: 'https://gone.netlify.app' },
] };
const state = { checks: {
  'app-one-site': { status: 'healthy', since: '2026-11-10T03:00:00.000Z', detail: '3/3 checks' },
  apptwo: { status: 'down', since: '2026-12-08T01:00:00.000Z', detail: 'HTTP 502' },
  'model:o3-mini': { status: 'degraded', since: '2026-11-01T00:00:00.000Z', detail: 'retired', repos: ['AppOne'] },
  'model:gpt-4o': { status: 'healthy', since: '2026-11-01T00:00:00.000Z', detail: 'live', repos: ['AppOne'] },
} };

test('summarizeWatchtower keys apps by repo (else check name) and keeps only bad models', () => {
  const s = summarizeWatchtower(registry, state);
  assert.deepEqual(Object.keys(s.apps), ['appone', 'apptwo'], 'an app with no state is left out');
  assert.equal(s.apps.appone[0].since, '2026-11-10');
  assert.deepEqual(s.models, { appone: [{ id: 'o3-mini', status: 'degraded', detail: 'retired' }] });
});

test('liveStatusLine reads one line per repo and is null for an unwatched repo', () => {
  const s = summarizeWatchtower(registry, state);
  assert.equal(liveStatusLine(s, 'AppOne'),
    '**Live status (Watchtower, hourly):** **healthy** since 2026-11-10 (3/3 checks). Retired or shutting-down model ids in its code: `o3-mini`.');
  assert.match(liveStatusLine(s, 'apptwo')!, /\*\*down\*\* since 2026-12-08 \(HTTP 502\)\.$/);
  assert.equal(liveStatusLine(s, 'Other'), null);
  assert.equal(liveStatusLine(null, 'AppOne'), null);
});

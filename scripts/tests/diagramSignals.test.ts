// Diagram staleness baseline (web/src/diagramSignals.ts).
// Run: npx tsx --test scripts/tests/diagramSignals.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextEntry } from '../../web/src/diagramSignals.js';

const sig = { deps: 'a', functions: 'b', srcDirs: 'c', infra: 'd' };

test('no history, or the old format, takes a baseline and is not flagged', () => {
  assert.equal(nextEntry(undefined, sig, '2026-10-01', 'now').stale, false);
  const old = { depsHash: 'x', functionsHash: 'y', srcDirsHash: 'z', stale: false, lastChecked: 't' };
  const e = nextEntry(old as never, sig, '2026-10-01', 'now');
  assert.deepEqual([e.stale, e.baseline, e.baselineFrom], [false, sig, '2026-10-01']);
});

test('a change stays flagged on later runs until the diagram is updated', () => {
  const first = nextEntry(undefined, sig, '2026-10-01', 't1');
  const changed = { ...sig, infra: 'NEW' };
  const second = nextEntry(first, changed, '2026-10-01', 't2');
  assert.deepEqual([second.stale, second.changed], [true, ['infra']]);
  const third = nextEntry(second, changed, '2026-10-01', 't3');
  assert.equal(third.stale, true, 'the old check cleared itself the next night');
  const edited = nextEntry(third, changed, '2026-12-08', 't4');
  assert.deepEqual([edited.stale, edited.baseline.infra], [false, 'NEW'], 'editing the diagram resets the baseline');
});

test('a signal added in a later version joins the baseline without a flag', () => {
  const prev = nextEntry(undefined, { deps: 'a' }, '2026-10-01', 't1');
  assert.equal(nextEntry(prev, sig, '2026-10-01', 't2').stale, false);
});

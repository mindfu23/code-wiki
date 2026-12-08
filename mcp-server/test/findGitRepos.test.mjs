// Repo discovery looks two folder levels down, so grouping folders (group/app) are found,
// including independent repos inside a workspace repo, and never past the depth limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findGitRepos } from '../dist/utils/gitUtils.js';

test('finds top-level and grouped repos, finds repos inside repos, skips node_modules, hidden and depth 3', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'findgit-'));
  const repo = async (rel) => fs.mkdir(path.join(root, rel, '.git'), { recursive: true });
  await repo('top');
  await repo('group/nested');
  await repo('top/inner');                 // independent repo inside a workspace repo
  await fs.writeFile(path.join(root, 'top', 'sub'), '');
  await fs.mkdir(path.join(root, 'top', 'submod'), { recursive: true });
  await fs.writeFile(path.join(root, 'top', 'submod', '.git'), 'gitdir: ../.git/modules/submod'); // submodule: not counted
  await repo('node_modules/pkg');          // skipped folder
  await repo('a/b/too-deep');              // depth 3
  await repo('.hidden/repo');              // hidden folder
  try {
    const found = (await findGitRepos(root)).map((p) => path.relative(root, p)).sort();
    assert.deepEqual(found, ['group/nested', 'top', 'top/inner']);
    const shallow = (await findGitRepos(root, 1)).map((p) => path.relative(root, p));
    assert.deepEqual(shallow, ['top']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('SKIP_REPOS matches a grouping folder, the repo folder or its GitHub name', async () => {
  const { isSkippedRepo } = await import('../dist/utils/gitUtils.js');
  const src = '/work';
  assert.equal(isSkippedRepo('/work/school/app', src, ['school']), true);
  assert.equal(isSkippedRepo('/work/School/app', src, ['school']), true);
  assert.equal(isSkippedRepo('/work/app', src, ['app']), true);
  assert.equal(isSkippedRepo('/work/local-name', src, ['real-name'], 'https://github.com/me/Real-Name.git'), true);
  assert.equal(isSkippedRepo('/work/app', src, ['school']), false);
  assert.equal(isSkippedRepo('/work/app', src, []), false);
});

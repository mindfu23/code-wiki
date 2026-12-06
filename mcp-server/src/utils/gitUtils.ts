/**
 * Git utilities using simple-git
 */

import { simpleGit, SimpleGit } from 'simple-git';
import { GitStatus, PullResult, CloneResult } from '../types/index.js';
import { logger } from './logger.js';
import * as fs from 'fs/promises';
import * as path from 'path';

/**
 * Check if a directory is a git repository
 */
export async function isGitRepo(dirPath: string): Promise<boolean> {
  try {
    const gitDir = path.join(dirPath, '.git');
    const stat = await fs.stat(gitDir);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Get git status for a repository
 */
export async function getGitStatus(repoPath: string): Promise<GitStatus> {
  const git: SimpleGit = simpleGit(repoPath);

  try {
    const status = await git.status();
    const branch = status.current || 'unknown';

    return {
      ahead: status.ahead,
      behind: status.behind,
      hasChanges: !status.isClean(),
      currentBranch: branch,
    };
  } catch (error) {
    logger.error('gitUtils', `Failed to get status for ${repoPath}`, error);
    return {
      ahead: 0,
      behind: 0,
      hasChanges: false,
      currentBranch: 'unknown',
    };
  }
}

/**
 * Get the remote URL for a repository
 */
export async function getRemoteUrl(repoPath: string): Promise<string | undefined> {
  const git: SimpleGit = simpleGit(repoPath);

  try {
    const remotes = await git.getRemotes(true);
    const origin = remotes.find(r => r.name === 'origin');
    return origin?.refs?.fetch;
  } catch (error) {
    logger.debug('gitUtils', `No remote found for ${repoPath}`);
    return undefined;
  }
}

/**
 * Get the latest commit info
 */
export async function getLatestCommit(repoPath: string): Promise<{ sha: string; date: string } | undefined> {
  const git: SimpleGit = simpleGit(repoPath);

  try {
    const log = await git.log({ maxCount: 1 });
    if (log.latest) {
      return {
        sha: log.latest.hash,
        date: log.latest.date,
      };
    }
  } catch (error) {
    logger.debug('gitUtils', `Failed to get latest commit for ${repoPath}`);
  }
  return undefined;
}

/**
 * Fetch updates from remote
 */
export async function fetchUpdates(repoPath: string): Promise<boolean> {
  const git: SimpleGit = simpleGit(repoPath);

  try {
    await git.fetch();
    return true;
  } catch (error) {
    logger.warn('gitUtils', `Failed to fetch ${repoPath}`, error);
    return false;
  }
}

/**
 * Pull updates from remote
 */
export async function pullUpdates(repoPath: string): Promise<PullResult> {
  const git: SimpleGit = simpleGit(repoPath);

  try {
    const result = await git.pull();
    const updated = result.summary.changes > 0 || result.summary.insertions > 0 || result.summary.deletions > 0;

    return {
      success: true,
      updated,
      message: updated
        ? `Updated: ${result.summary.changes} changes, ${result.summary.insertions} insertions, ${result.summary.deletions} deletions`
        : 'Already up to date',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.error('gitUtils', `Failed to pull ${repoPath}`, error);
    return {
      success: false,
      updated: false,
      message,
    };
  }
}

/**
 * Clone a repository
 */
export async function cloneRepo(url: string, targetDir: string): Promise<CloneResult> {
  try {
    await simpleGit().clone(url, targetDir);
    return {
      success: true,
      path: targetDir,
      message: `Cloned to ${targetDir}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.error('gitUtils', `Failed to clone ${url}`, error);
    return {
      success: false,
      path: targetDir,
      message,
    };
  }
}

/** Folders never searched for nested repositories. */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'vendor', '__pycache__']);

/**
 * Find git repositories under a directory, up to `maxDepth` folder levels down (default 2), so
 * grouping folders such as `school-projects/app` are found. Repositories are searched too:
 * a folder with its own `.git` directory inside a repo is a separate project (e.g. `games`
 * is a small workspace repo holding `games/board-app`). Submodules have a `.git` file, not
 * a directory, so they are not counted.
 */
export async function findGitRepos(parentDir: string, maxDepth = 2): Promise<string[]> {
  const repos: string[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      logger.error('gitUtils', `Failed to scan ${dir}`, error);
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const childPath = path.join(dir, entry.name);
      if (await isGitRepo(childPath)) repos.push(childPath);
      if (depth < maxDepth) await walk(childPath, depth + 1);
    }
  }

  await walk(parentDir, 1);
  return repos;
}

/**
 * True when a repo should be left out: its GitHub repo name, or any folder on its path below
 * the source directory, is in `skip` (lower-case names).
 */
export function isSkippedRepo(repoPath: string, sourceDir: string, skip: string[], remoteUrl?: string | null): boolean {
  if (!skip.length) return false;
  const folders = path.relative(sourceDir, repoPath).split(path.sep).filter(Boolean);
  const remoteName = remoteUrl?.match(/[/:]([^/:]+?)(?:\.git)?$/)?.[1];
  return [...folders, ...(remoteName ? [remoteName] : [])].some((n) => skip.includes(n.toLowerCase()));
}

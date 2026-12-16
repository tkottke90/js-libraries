#!/usr/bin/env node
/**
 * Prints the workspace directories (one per line) affected by the changes
 * between two git refs, so CI can test only those packages.
 *
 * A workspace is affected when:
 * - a file inside `packages/<name>/` changed, or
 * - it depends on another affected workspace (e.g. a change to js-errors also
 *   affects logger and express-client), or
 * - a shared root file that every package's tests rely on changed
 *   (see SHARED_FILES), in which case every workspace is affected.
 *
 * If the diff cannot be computed (e.g. an unknown base ref after a force
 * push), every workspace is reported so nothing goes untested.
 *
 * Usage: node scripts/ci/affected-workspaces.mjs <base-ref> [head-ref]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Root files whose changes can alter any package's test results. */
const SHARED_FILES = [
  /^package\.json$/,
  /^package-lock\.json$/,
  /^tsconfig(\.base)?\.json$/,
  /^vitest\.workspace\.ts$/,
];

const [base, head = 'HEAD'] = process.argv.slice(2);
if (!base) {
  console.error('Usage: affected-workspaces.mjs <base-ref> [head-ref]');
  process.exit(2);
}

const workspaces = readdirSync('packages')
  .map((name) => join('packages', name))
  .filter((dir) => existsSync(join(dir, 'package.json')))
  .map((dir) => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const deps = Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.peerDependencies,
    });
    return { dir, name: pkg.name, deps };
  });

function changedFiles() {
  try {
    return execFileSync('git', ['diff', '--name-only', `${base}...${head}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .split('\n')
      .filter(Boolean);
  } catch (error) {
    console.error(
      `[affected] git diff ${base}...${head} failed; testing all workspaces.`
    );
    console.error(String(error.message ?? error));
    return null;
  }
}

function affectedDirs(files) {
  if (
    files === null ||
    files.some((f) => SHARED_FILES.some((re) => re.test(f)))
  ) {
    return workspaces.map((w) => w.dir);
  }

  const affected = new Set(
    workspaces
      .filter((w) => files.some((f) => f.startsWith(`${w.dir}/`)))
      .map((w) => w.name)
  );

  // Add dependents until nothing new is found (handles transitive chains).
  let grew = true;
  while (grew) {
    grew = false;
    for (const w of workspaces) {
      if (!affected.has(w.name) && w.deps.some((d) => affected.has(d))) {
        affected.add(w.name);
        grew = true;
      }
    }
  }

  return workspaces.filter((w) => affected.has(w.name)).map((w) => w.dir);
}

const dirs = affectedDirs(changedFiles());
if (dirs.length) console.log(dirs.join('\n'));

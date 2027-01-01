/**
 * @fileoverview Drift tests linking every private R2-only path list to
 * `PRIVATE_R2_ONLY_ROOTS` (#372).
 */

import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {PRIVATE_NOT_FOUND_PATHS} from '../../scripts/smoke-check-private-paths.js';
import {
  PRIVATE_R2_ONLY_ROOTS,
  isPrivateR2OnlyRelPath,
} from './private-r2-paths.js';

const SMOKE_REL_PATHS = PRIVATE_NOT_FOUND_PATHS.map((p) =>
  p.replace('/data/v1/', ''),
);

/** The private roots named in `e2e/verify_private_assets.py`. */
function pythonRoots(): string[] {
  const py = readFileSync('e2e/verify_private_assets.py', 'utf8');
  const always = /ALWAYS_PRIVATE_ASSET_PATHS = \(([^)]*)\)/.exec(py)?.[1] ?? '';
  const files = [...always.matchAll(/"\/data\/v1\/([^"]+)"/g)].map((m) => m[1]);
  const dirs = [...py.matchAll(/f"\/data\/v1\/([a-z]+\/)/g)].map((m) => m[1]);
  return [...dirs, ...files].sort();
}

describe('PRIVATE_R2_ONLY_ROOTS', () => {
  it('are all private at the edge', () => {
    const samples = PRIVATE_R2_ONLY_ROOTS.map((root) =>
      root.endsWith('/') ? `${root}sample.bin` : root,
    );

    expect(samples.filter((p) => !isPrivateR2OnlyRelPath(p))).toEqual([]);
  });

  it('are each smoke-checked by at least one live path', () => {
    const unchecked = PRIVATE_R2_ONLY_ROOTS.filter(
      (root) =>
        !SMOKE_REL_PATHS.some((p) =>
          root.endsWith('/') ? p.startsWith(root) : p === root,
        ),
    );

    expect(unchecked).toEqual([]);
  });

  it('cover every smoke-checked path', () => {
    expect(SMOKE_REL_PATHS.filter((p) => !isPrivateR2OnlyRelPath(p))).toEqual(
      [],
    );
  });

  it('match the roots in the Python e2e check', () => {
    expect(pythonRoots()).toEqual([...PRIVATE_R2_ONLY_ROOTS].sort());
  });
});

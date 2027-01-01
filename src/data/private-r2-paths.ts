/**
 * Compiled artifacts under `data/v1/` that are read only from R2 (`DATA_BUCKET`) and
 * never published as public Static Assets; directories end with `/`.
 */
export const PRIVATE_R2_ONLY_ROOTS = [
  'feeds/',
  'transfers/',
  'registry.capnp.bin',
  'index.json',
] as const;

/**
 * Returns `true` for compiled artifacts that must be read exclusively from R2
 * (`DATA_BUCKET`) and never fall back to public Static Assets (`ASSETS`).
 */
export function isPrivateR2OnlyRelPath(cleanRel: string): boolean {
  const lower = cleanRel.toLowerCase();
  return (
    PRIVATE_R2_ONLY_ROOTS.some((root) =>
      root.endsWith('/') ? lower.startsWith(root) : lower === root,
    ) || lower.endsWith('.capnp.bin')
  );
}

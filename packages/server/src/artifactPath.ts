import { isAbsolute, resolve, relative, sep } from 'node:path'

export class ArtifactPathError extends Error {
  constructor(readonly code: 'absolute_path' | 'path_escape' | 'empty_path') {
    super(`Artifact path rejected: ${code}`)
    this.name = 'ArtifactPathError'
  }
}

/**
 * Resolve a caller-supplied relative path against an approved root and confirm
 * the result stays inside that root. Rejects absolute inputs and any `..`
 * traversal that would escape the root. Returns the absolute resolved path.
 */
export function resolveWithinRoot(root: string, relativePath: string): string {
  if (relativePath.length === 0) {
    throw new ArtifactPathError('empty_path')
  }
  if (isAbsolute(relativePath)) {
    throw new ArtifactPathError('absolute_path')
  }
  const absoluteRoot = resolve(root)
  const resolved = resolve(absoluteRoot, relativePath)
  const inside = relative(absoluteRoot, resolved)
  if (
    inside === '' ||
    inside === '..' ||
    inside.startsWith(`..${sep}`) ||
    isAbsolute(inside)
  ) {
    throw new ArtifactPathError('path_escape')
  }
  return resolved
}

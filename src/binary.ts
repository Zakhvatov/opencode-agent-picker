import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, resolve as resolvePath } from 'node:path'

export function isExecutableFile(path: string): boolean {
  try {
    if (!path || !existsSync(path)) return false
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Finds a CLI even when the GUI app starts the worker with a short PATH. */
export function resolveExecutable(
  envVar: 'OPENCODE_BIN' | 'ORCA_BIN',
  name: string,
  extraCandidates: readonly string[]
): string {
  const fromEnv = process.env[envVar]?.trim()
  if (fromEnv) {
    const expanded =
      fromEnv === '~'
        ? homedir()
        : fromEnv.startsWith('~/')
          ? join(homedir(), fromEnv.slice(2))
          : fromEnv
    const resolved = resolvePath(expanded)
    if (isExecutableFile(resolved)) return resolved
  }

  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const candidates = [...pathDirs.map((dir) => join(dir, name)), ...extraCandidates]
  for (const candidate of candidates) {
    const resolved = resolvePath(candidate)
    if (isExecutableFile(resolved)) return resolved
  }
  return name
}

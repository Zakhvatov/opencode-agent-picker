// Minimal Node typings for the tiny surface the worker uses. Orca ships no @types/node in
// plugin folders, so these declarations keep `tsc -p .` self-contained.

declare module 'node:child_process' {
  export interface ExecFileOptions {
    cwd?: string
    env?: Record<string, string | undefined>
    timeout?: number
    maxBuffer?: number
    encoding?: 'utf8'
    signal?: AbortSignal
    windowsHide?: boolean
  }

  export interface ExecFileInfo {
    code?: string | number | null
    killed?: boolean
    signal?: string | null
    name?: string
    message?: string
    stdout?: string
    stderr?: string
  }

  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: ExecFileInfo | null, stdout: string, stderr: string) => void
  ): void

  export interface ChildStream {
    on(event: 'data', listener: (chunk: unknown) => void): void
  }

  export interface ChildProcessLike {
    stdout: ChildStream | null
    stderr: ChildStream | null
    on(event: 'error', listener: (error: Error) => void): void
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void
    kill(signal?: string): boolean
  }

  export interface SpawnOptions {
    env?: Record<string, string | undefined>
    windowsHide?: boolean
  }

  export function spawn(
    command: string,
    args: readonly string[],
    options?: SpawnOptions
  ): ChildProcessLike
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function accessSync(path: string, mode?: number): void
  export const constants: { X_OK: number }
}

declare module 'node:os' {
  export function homedir(): string
}

declare module 'node:path' {
  export const delimiter: string
  export function join(...parts: string[]): string
}

declare const process: {
  readonly env: Record<string, string | undefined>
  readonly platform: string
  readonly version: string
  cwd(): string
}

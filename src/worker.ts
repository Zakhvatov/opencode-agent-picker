import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import { OpenCodeClient } from './opencode/client'
import type { OpenCodeService } from './opencode/types'
import { OrcaCliLauncher, type NativeChatLauncher } from './orca/launcher'
import {
  applyAgent,
  loadPickerState,
  selectChat,
  startChat,
  type PickerDeps,
  type PickerHost
} from './picker'
import { problemFromUnknown } from './problems'
import type { PickerState } from './protocol'

export type WorkerDeps = {
  opencode: OpenCodeService
  launcher?: NativeChatLauncher
  now?: () => number
  debounceMs?: number
}

function createHost(orca: OrcaWorkerApi): PickerHost {
  return {
    readContext: () => orca.host.call('workspace.readContext'),
    listWorkspaces: async () => (await orca.host.call('workspace.list', {})).workspaces,
    listAgents: async (workspaceId) =>
      (await orca.host.call('agents.list', { workspaceId })).agents,
    getStorage: (key) => orca.storage.get(key),
    setStorage: async (key, value) => {
      await orca.storage.set(key, value)
    }
  }
}

const deactivators = new Set<() => void>()

/**
 * Builds the worker with injectable OpenCode access, so tests can run the real handlers
 * without spawning the CLI.
 */
export function createWorker(deps: WorkerDeps): (orca: OrcaWorkerApi) => void {
  return (orca: OrcaWorkerApi): void => {
    const host = createHost(orca)
    const pickerDeps: PickerDeps = {
      host,
      opencode: deps.opencode,
      launcher: deps.launcher,
      now: deps.now
    }
    const disposables: Disposable[] = []
    let active = false
    let disposed = false
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    let refreshAbort: AbortController | null = null
    let watcher: { dispose(): void } | null = null
    let refreshVersion = 0

    const postState = (state: PickerState): void => {
      if (!disposed && active) orca.panels.post('picker.changed', state)
    }

    const refreshNow = async (): Promise<void> => {
      if (disposed || !active) return
      const version = ++refreshVersion
      refreshAbort?.abort()
      const controller = new AbortController()
      refreshAbort = controller
      try {
        const state = await loadPickerState(pickerDeps, { signal: controller.signal })
        if (version === refreshVersion) postState(state)
      } catch (cause) {
        orca.log(`picker refresh failed: ${problemFromUnknown(cause).message}`)
      } finally {
        if (refreshAbort === controller) refreshAbort = null
      }
    }

    const scheduleRefresh = (): void => {
      if (disposed || !active) return
      if (refreshTimer) clearTimeout(refreshTimer)
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        void refreshNow()
      }, deps.debounceMs ?? 250)
    }

    const ensureWatcher = (): void => {
      if (watcher || disposed || !deps.opencode.watchAgentEvents) return
      watcher = deps.opencode.watchAgentEvents(() => scheduleRefresh())
    }

    const markActive = (): void => {
      active = true
      ensureWatcher()
    }

    orca.panels.handle('picker.load', async (_input, context) => {
      markActive()
      return loadPickerState(pickerDeps, { signal: context.signal })
    })

    orca.panels.handle('picker.selectChat', async (input, context) => {
      markActive()
      const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : ''
      refreshAbort?.abort()
      refreshVersion++
      const state = await selectChat(pickerDeps, sessionId, { signal: context.signal })
      refreshVersion++
      if (!context.signal.aborted && state.workspace && state.error?.code !== 'CANCELLED') {
        postState(state)
      }
      return state
    })

    orca.panels.handle('picker.applyAgent', async (input, context) => {
      markActive()
      const outcome = await applyAgent(pickerDeps, input, { signal: context.signal })
      if (outcome.state) {
        refreshVersion++
        postState(outcome.state)
      }
      return outcome.result
    })

    orca.panels.handle('picker.startChat', async (input, context) => {
      markActive()
      const result = await startChat(pickerDeps, input, { signal: context.signal })
      if (result.ok) scheduleRefresh()
      return result
    })

    disposables.push(
      orca.events.on('agent.status.changed', () => {
        scheduleRefresh()
      })
    )
    disposables.push(
      orca.events.on('workspace.changed', () => {
        scheduleRefresh()
      })
    )

    const dispose = () => {
      if (disposed) return
      disposed = true
      if (refreshTimer) clearTimeout(refreshTimer)
      refreshTimer = null
      refreshAbort?.abort()
      refreshAbort = null
      watcher?.dispose()
      watcher = null
      for (const disposable of disposables) disposable.dispose()
      disposables.length = 0
      deactivators.delete(dispose)
    }
    deactivators.add(dispose)
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  createWorker({
    opencode: new OpenCodeClient(),
    launcher: new OrcaCliLauncher()
  })(orca)
}

export function deactivate(): void {
  for (const dispose of [...deactivators]) dispose()
  deactivators.clear()
}

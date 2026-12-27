// The panel <-> worker contract, declared once and shared by both sides.
export {}

export type PickerProblemCode =
  | 'NO_WORKSPACE'
  | 'REMOTE_WORKSPACE'
  | 'OPENCODE_NOT_FOUND'
  | 'OPENCODE_UNSUPPORTED'
  | 'OPENCODE_UNAVAILABLE'
  | 'OPENCODE_TIMEOUT'
  | 'BAD_RESPONSE'
  | 'INVALID_INPUT'
  | 'SESSION_NOT_FOUND'
  | 'AGENT_NOT_FOUND'
  | 'CHAT_SESSION_ID_UNSUPPORTED'
  | 'APPLY_UNCONFIRMED'
  | 'LAUNCH_FAILED'
  | 'CANCELLED'
  | 'UNKNOWN'

export type PickerProblem = {
  code: PickerProblemCode
  message: string
}

export type PickerWorkspace = {
  id: string
  name: string
  branch: string
  path: string
}

export type PickerChat = {
  sessionId: string
  title: string | null
  state: string | null
  currentAgentId: string | null
  unavailable: boolean
}

export type PickerAgent = {
  id: string
  name: string
  description: string
  mode: string
}

export type PickerState = {
  workspace: PickerWorkspace | null
  chats: PickerChat[]
  agents: PickerAgent[]
  selectedChatId: string | null
  currentAgentId: string | null
  error: PickerProblem | null
  opencodeVersion: string | null
  ignoredChats: number
  updatedAt: number
}

export type PickerApplyResult = {
  ok: boolean
  currentAgentId?: string
  errorCode?: PickerProblemCode
  message?: string
}

export type PickerStartResult = {
  ok: boolean
  sessionId?: string
  agentId?: string
  errorCode?: PickerProblemCode
  message?: string
}

export type PickerLoadInput = Record<string, never>

declare module 'orca' {
  interface PluginRequests {
    'picker.load': { input: PickerLoadInput; output: PickerState }
    'picker.selectChat': { input: { sessionId: string }; output: PickerState }
    'picker.applyAgent': {
      input: { sessionId: string; agentId: string }
      output: PickerApplyResult
    }
    'picker.startChat': {
      input: { agentId: string }
      output: PickerStartResult
    }
  }
  interface PluginPanelEvents {
    'picker.changed': PickerState
  }
}

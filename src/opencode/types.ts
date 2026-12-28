export type OpenCodeAgent = {
  id: string
  name: string
  description: string
  mode: string
}

export type OpenCodeSession = {
  id: string
  agent: string | null
  title: string | null
}

export type OpenCodeSessionSummary = OpenCodeSession & {
  created: number | null
}

export type AgentChangeEvent = {
  sessionId: string
  agentId: string
}

export type CallOptions = {
  signal?: AbortSignal
  directory?: string
}

export interface OpenCodeService {
  version(options?: CallOptions): Promise<string>
  listAgents(directory: string, options?: CallOptions): Promise<OpenCodeAgent[]>
  getSession(sessionId: string, options?: CallOptions): Promise<OpenCodeSession>
  listSessions(directory: string, options?: CallOptions): Promise<OpenCodeSessionSummary[]>
  switchAgent(sessionId: string, agentId: string, options?: CallOptions): Promise<void>
  watchAgentEvents?(onChange: (event: AgentChangeEvent) => void): { dispose(): void }
}

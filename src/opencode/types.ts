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

export type AgentChangeEvent = {
  sessionId: string
  agentId: string
}

export type CallOptions = {
  signal?: AbortSignal
}

export interface OpenCodeService {
  version(options?: CallOptions): Promise<string>
  listAgents(directory: string, options?: CallOptions): Promise<OpenCodeAgent[]>
  getSession(sessionId: string, options?: CallOptions): Promise<OpenCodeSession>
  switchAgent(sessionId: string, agentId: string, options?: CallOptions): Promise<void>
  watchAgentEvents?(onChange: (event: AgentChangeEvent) => void): { dispose(): void }
}

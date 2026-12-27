import { defineCheck } from 'orca/testing'

// Deterministic scenarios avoid calling the local OpenCode binary while check renders the panel.
export default defineCheck({
  'no-workspace': {
    results: {
      'workspace.readContext': null
    }
  },
  'remote-workspace': {
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-remote',
        branch: 'main',
        displayName: 'Remote Project',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-remote',
            kind: 'worktree',
            name: 'Remote Project',
            path: '/remote/project',
            branch: 'main',
            hostId: 'ssh:box'
          }
        ],
        truncated: false
      }
    }
  }
})

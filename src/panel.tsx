import {
  atom,
  Callout,
  EmptyState,
  Heading,
  IconButton,
  List,
  ListItem,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import { problemFromUnknown } from './problems'
import type { PickerChat, PickerProblem, PickerState } from './protocol'

const state = atom<PickerState | null>(null)
const loading = atom(true)
const applying = atom(false)
const starting = atom(false)
const localError = atom<PickerProblem | null>(null)
const actionError = atom<PickerProblem | null>(null)

const REQUEST_TIMEOUT_MS = 60_000

function chatLabel(chat: PickerChat, chats: PickerChat[]): string {
  if (chat.title) {
    const duplicate = chats.some((other) => other.sessionId !== chat.sessionId && other.title === chat.title)
    if (!duplicate) return chat.title
    return `${chat.title} (${chat.sessionId.slice(0, 8)}…)`
  }
  return chat.sessionId.slice(0, 16)
}

async function refresh(): Promise<void> {
  set(loading, true)
  set(actionError, null)
  set(localError, null)
  try {
    const next = await plugin.request(
      'picker.load',
      { force: true },
      { timeoutMs: REQUEST_TIMEOUT_MS }
    )
    set(state, next)
  } catch (cause) {
    set(localError, problemFromUnknown(cause))
  } finally {
    set(loading, false)
  }
}

async function selectChat(sessionId: string): Promise<void> {
  if (!sessionId) return
  set(loading, true)
  set(actionError, null)
  set(localError, null)
  try {
    const next = await plugin.request(
      'picker.selectChat',
      { sessionId },
      { timeoutMs: REQUEST_TIMEOUT_MS }
    )
    set(state, next)
  } catch (cause) {
    set(localError, problemFromUnknown(cause))
  } finally {
    set(loading, false)
  }
}

async function startNewChat(agentId: string): Promise<void> {
  if (!agentId || read(starting) || read(applying)) return
  set(starting, true)
  set(actionError, null)
  set(localError, null)
  try {
    const result = await plugin.request(
      'picker.startChat',
      { agentId },
      { timeoutMs: REQUEST_TIMEOUT_MS }
    )
    if (!result.ok) {
      set(actionError, {
        code: result.errorCode ?? 'LAUNCH_FAILED',
        message: result.message ?? 'Не удалось открыть новый чат с выбранным агентом.'
      })
    }
  } catch (cause) {
    set(actionError, problemFromUnknown(cause))
  } finally {
    set(starting, false)
  }
}

async function chooseAgent(agentId: string): Promise<void> {
  const current = read(state)
  if (!current?.selectedChatId || !agentId || read(applying)) return
  if (agentId === current.currentAgentId) return
  set(applying, true)
  set(actionError, null)
  set(localError, null)
  try {
    const result = await plugin.request(
      'picker.applyAgent',
      { sessionId: current.selectedChatId, agentId },
      { timeoutMs: REQUEST_TIMEOUT_MS }
    )
    if (!result.ok) {
      set(actionError, {
        code: result.errorCode ?? 'UNKNOWN',
        message: result.message ?? 'OpenCode отклонил запрос.'
      })
    }
  } catch (cause) {
    set(actionError, problemFromUnknown(cause))
  } finally {
    set(applying, false)
  }
}

/** Runs once before the first render; subscriptions end with the panel. */
export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('picker.changed', (payload) => {
      set(state, payload)
      set(loading, false)
    })
  )
  void refresh()
}

export default function Panel() {
  const current = read(state)
  const isLoading = read(loading)
  const isApplying = read(applying)
  const isStarting = read(starting)
  const local = read(localError)
  const action = read(actionError)
  const error = action ?? local ?? current?.error ?? null

  const agents = current?.agents ?? []
  const currentAgentId =
    current?.currentAgentId && agents.some((agent) => agent.id === current.currentAgentId)
      ? current.currentAgentId
      : undefined
  const selectedChat =
    current?.chats.find((chat) => chat.sessionId === current.selectedChatId) ?? null
  const canStartChat = !!current && current.chats.length === 0

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={2}>Агент OpenCode</Heading>
        <IconButton
          icon="refresh"
          label="Обновить"
          variant="ghost"
          disabled={isLoading || isApplying || isStarting}
          onPress={() => {
            void refresh()
          }}
        />
      </Row>

      {error ? (
        <Callout tone="danger" title="Ошибка">
          {error.message}
        </Callout>
      ) : null}

      {!current && isLoading ? (
        <Row gap="sm" align="center">
          <Spinner label="Загрузка" />
          <Text muted>Загружаю…</Text>
        </Row>
      ) : null}

      {!current && !isLoading ? (
        <EmptyState
          title="Нет данных"
          description="Нажмите «Обновить», чтобы загрузить состояние."
          icon="agent"
        />
      ) : null}

      {current && !current.workspace ? (
        <EmptyState
          title="Нет workspace"
          description="Откройте локальный workspace Orca и обновите панель."
          icon="folder"
        />
      ) : null}

      {current && current.workspace && current.error?.code !== 'REMOTE_WORKSPACE' ? (
        <>
          {current.chats.length === 0 ? (
            <Text muted size="xs">
              Нажмите на агента, чтобы открыть новый Native Chat с ним.
            </Text>
          ) : null}

          {current.chats.length > 1 ? (
            <Select
              label="Чат"
              value={current.selectedChatId ?? undefined}
              placeholder="Выберите чат"
              options={current.chats.map((chat) => ({
                value: chat.sessionId,
                label: chatLabel(chat, current.chats)
              }))}
              disabled={isLoading || isApplying || isStarting}
              onChange={(value) => {
                void selectChat(value)
              }}
            />
          ) : null}

          {selectedChat?.unavailable ? (
            <Callout tone="warning" title="Сессия OpenCode не найдена">
              Чат есть в Orca, но OpenCode не вернул его сессию.
            </Callout>
          ) : null}

          {current.agents.length === 0 ? (
            <EmptyState
              title="Нет агентов OpenCode"
              description="Проверьте настройки проекта OpenCode и доступность CLI."
              icon="agent"
            />
          ) : (
            <Stack gap="xs">
              <List label="Агент">
                {current.agents.map((agent) => (
                  <ListItem
                    key={agent.id}
                    title={agent.name === agent.id ? agent.id : agent.name}
                    current={agent.id === currentAgentId}
                    disabled={
                      (!selectedChat && !canStartChat) ||
                      isApplying ||
                      isStarting ||
                      isLoading
                    }
                    onPress={() => {
                      if (canStartChat) {
                        void startNewChat(agent.id)
                      } else {
                        void chooseAgent(agent.id)
                      }
                    }}
                  />
                ))}
              </List>
              {isStarting ? (
                <Text muted size="xs">
                  Открываю чат…
                </Text>
              ) : isApplying ? (
                <Text muted size="xs">
                  Применяю…
                </Text>
              ) : null}
            </Stack>
          )}
        </>
      ) : null}
    </Stack>
  )
}

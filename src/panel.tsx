import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  Heading,
  IconButton,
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

/** Last state reported by the worker; null before the first answer. */
const state = atom<PickerState | null>(null)
const loading = atom(true)
const applying = atom(false)
const chosenAgentId = atom<string | null>(null)
const localError = atom<PickerProblem | null>(null)
const notice = atom<{ tone: 'success' | 'danger'; title: string; text: string } | null>(null)

const REQUEST_TIMEOUT_MS = 60_000

function chatLabel(chat: PickerChat): string {
  const shortId = chat.sessionId.length > 16 ? `${chat.sessionId.slice(0, 16)}…` : chat.sessionId
  return chat.title ? `${chat.title} (${shortId})` : shortId
}

async function refresh(): Promise<void> {
  set(loading, true)
  set(notice, null)
  set(localError, null)
  try {
    const next = await plugin.request(
      'picker.load',
      { force: true },
      { timeoutMs: REQUEST_TIMEOUT_MS }
    )
    set(state, next)
    set(chosenAgentId, null)
  } catch (cause) {
    set(localError, problemFromUnknown(cause))
  } finally {
    set(loading, false)
  }
}

async function selectChat(sessionId: string): Promise<void> {
  if (!sessionId) return
  set(loading, true)
  set(notice, null)
  set(localError, null)
  try {
    const next = await plugin.request(
      'picker.selectChat',
      { sessionId },
      { timeoutMs: REQUEST_TIMEOUT_MS }
    )
    set(state, next)
    set(chosenAgentId, null)
  } catch (cause) {
    set(localError, problemFromUnknown(cause))
  } finally {
    set(loading, false)
  }
}

async function applySelected(agentId: string): Promise<void> {
  const current = read(state)
  if (!current?.selectedChatId || !agentId || read(applying)) return
  set(applying, true)
  set(notice, null)
  set(localError, null)
  try {
    const result = await plugin.request(
      'picker.applyAgent',
      { sessionId: current.selectedChatId, agentId },
      { timeoutMs: REQUEST_TIMEOUT_MS }
    )
    if (result.ok) {
      set(chosenAgentId, null)
      set(notice, {
        tone: 'success',
        title: 'Агент изменён',
        text: `Теперь сессия работает с агентом ${result.currentAgentId ?? agentId}.`
      })
    } else {
      set(notice, {
        tone: 'danger',
        title: 'Не удалось сменить агента',
        text: result.message ?? 'OpenCode отклонил запрос.'
      })
    }
  } catch (cause) {
    set(notice, {
      tone: 'danger',
      title: 'Не удалось сменить агента',
      text: problemFromUnknown(cause).message
    })
  } finally {
    set(applying, false)
  }
}

/** Runs once before the first render; subscriptions end with the panel. */
export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('picker.changed', (payload) => {
      const current = read(state)
      set(state, payload)
      if (current?.selectedChatId !== payload.selectedChatId) set(chosenAgentId, null)
      set(loading, false)
    })
  )
  void refresh()
}

export default function Panel() {
  const current = read(state)
  const isLoading = read(loading)
  const isApplying = read(applying)
  const chosen = read(chosenAgentId)
  const local = read(localError)
  const noticeValue = read(notice)
  const error = current?.error ?? local

  const agents = current?.agents ?? []
  const selectedAgentId =
    chosen && agents.some((agent) => agent.id === chosen)
      ? chosen
      : current?.currentAgentId && agents.some((agent) => agent.id === current.currentAgentId)
        ? current.currentAgentId
        : (agents[0]?.id ?? '')
  const selectedAgent = agents.find((agent) => agent.id === selectedAgentId) ?? null
  const selectedChat =
    current?.chats.find((chat) => chat.sessionId === current.selectedChatId) ?? null
  const canApply =
    !!current &&
    !!selectedChat &&
    !!selectedAgentId &&
    selectedAgentId !== current.currentAgentId &&
    !isApplying &&
    !isLoading
  const canPick = !!current?.workspace && error?.code !== 'REMOTE_WORKSPACE'

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={2}>Агент OpenCode</Heading>
        <IconButton
          icon="refresh"
          label="Обновить"
          variant="ghost"
          disabled={isLoading || isApplying}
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

      {noticeValue ? (
        <Callout tone={noticeValue.tone} title={noticeValue.title}>
          {noticeValue.text}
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

      {current ? (
        <>
          {!current.workspace ? (
            <EmptyState
              title="Нет workspace"
              description="Откройте локальный workspace Orca и обновите панель."
              icon="folder"
            />
          ) : (
            <Stack gap="xs">
              <Text weight="semibold">{current.workspace.name}</Text>
              <Text muted size="xs">
                {current.workspace.path}
              </Text>
              {current.opencodeVersion ? (
                <Text muted size="xs">
                  OpenCode {current.opencodeVersion}
                </Text>
              ) : null}
            </Stack>
          )}

          {current.workspace && canPick ? (
            <>
              {current.chats.length === 0 ? (
                <EmptyState
                  title="Нет Native Chat"
                  description="Откройте Native Chat с агентом opencode в этом workspace."
                  icon="agent"
                />
              ) : (
                <Stack gap="xs">
                  <Select
                    label="Native Chat"
                    value={current.selectedChatId ?? undefined}
                    placeholder="Выберите чат"
                    options={current.chats.map((chat) => ({
                      value: chat.sessionId,
                      label: chatLabel(chat)
                    }))}
                    disabled={isLoading || isApplying}
                    onChange={(value) => {
                      void selectChat(value)
                    }}
                  />
                  {selectedChat ? (
                    <Row gap="xs" align="center" wrap>
                      <Text muted size="xs">
                        Текущий агент
                      </Text>
                      <Badge tone={selectedChat.currentAgentId ? 'accent' : 'neutral'}>
                        {selectedChat.currentAgentId ?? 'нет данных'}
                      </Badge>
                      {selectedChat.unavailable ? <Badge tone="warning">сессия не найдена</Badge> : null}
                    </Row>
                  ) : (
                    <Text muted size="xs">
                      Выберите чат, чтобы менять его агента.
                    </Text>
                  )}
                </Stack>
              )}

              {current.agents.length === 0 ? (
                <EmptyState
                  title="Нет агентов OpenCode"
                  description="Проверьте настройки проекта OpenCode и доступность CLI."
                  icon="agent"
                />
              ) : (
                <Stack gap="sm">
                  <Select
                    label="Агент OpenCode"
                    value={selectedAgentId}
                    options={current.agents.map((agent) => ({
                      value: agent.id,
                      label: agent.name === agent.id ? agent.id : `${agent.name} (${agent.id})`
                    }))}
                    disabled={!selectedChat || isApplying || isLoading}
                    onChange={(value) => set(chosenAgentId, value)}
                  />
                  {selectedAgent?.description ? (
                    <Text muted size="xs">
                      {selectedAgent.description}
                    </Text>
                  ) : null}
                  <Button
                    onPress={() => {
                      void applySelected(selectedAgentId)
                    }}
                    disabled={!canApply}
                  >
                    {isApplying ? 'Применяю…' : 'Сменить агента'}
                  </Button>
                </Stack>
              )}
            </>
          ) : null}
        </>
      ) : null}
    </Stack>
  )
}

# OpenCode Agent Picker

Плагин Orca для выбора агента OpenCode в существующей Native Chat. Плагин меняет агента в той же сессии `ses_...`: история и идентификатор сессии остаются на месте. Исходники Orca не меняются.

ADR с архитектурой и планом: [docs/adr/0001-opencode-agent-picker.md](docs/adr/0001-opencode-agent-picker.md).

## Что умеет

- Показывает агентов проекта OpenCode для активного локального workspace.
- Находит Native Chat этого workspace через `agents.list` Orca и читает текущего агента через OpenCode API.
- Меняет агента выбранной Native Chat через `POST /api/session/{sessionId}/agent` и подтверждает результат через `GET /api/session/{sessionId}`.
- Запоминает выбранный чат при нескольких Native Chat.
- Обновляет панель по событиям Orca (`agent.status.changed`, `workspace.changed`) и OpenCode (`session.agent.selected`), плюс есть кнопка обновления.
- Показывает понятные ошибки, если workspace удалённый, `opencode` не найден, сессия пропала или API ответил ошибкой.

## Ограничения

- Только локальные workspace (`hostId` равен `local` или пустой).
- Только Native Chat с агентом `opencode` и установленным OpenCode 2.x.
- Панель живёт в правой боковой области Orca. Встроить выбор в окно чата через публичный Plugin API Orca нельзя.
- Orca не сообщает, какой Native Chat сейчас открыт. При нескольких чатах выбор остаётся в панели.
- Если в workspace нет начатой Native Chat, клик по агенту открывает новый Native Chat с выбранным агентом через `orca agent launch --surface chat --focus`. Старый пустой черновик остаётся отдельной вкладкой, его можно закрыть.
- Новый Native Chat не попадает в `agents.list` Orca до первого сообщения, хотя сессия OpenCode у него уже есть. После первого сообщения панель его увидит.
- Не поддерживаются `opencode2`, терминальные агенты, SSH, WSL и paired runtime.
- HTTP API OpenCode помечен как experimental. Адаптер проверяет версию и наличие нужных вызовов при работе.

## Требования

- Orca 1.4.324 или новее (Host API 1.10).
- OpenCode 2.x, доступный как `opencode` в `PATH` или через переменную `OPENCODE_BIN`.
- Локальный workspace Orca с Native Chat на агенте `opencode`.

## Установка

### Как development-плагин

```sh
git clone <url-репозитория> opencode-agent-picker
cd opencode-agent-picker
orca plugin validate .
orca plugin dev load . --json
```

Orca попросит подтвердить доступ и вернёт fingerprint. Подтвердите установку:

```sh
orca plugin dev load . --approve <fingerprint>
orca plugin open local.opencode-agent-picker
```

Плагин запускается в профиле `trusted-worker` и получает три возможности: `workspace:read`, `agent:read`, `storage:own`. Доступа к `terminal:send` у него нет.

### Из репозитория GitHub

```sh
orca plugin install <owner>/<repo>
```

Если Orca попросит подтверждение, повторите команду с `--approve <fingerprint>` из её ответа.

## Использование

1. Откройте локальный workspace с Native Chat на агенте `opencode`.
2. Откройте панель `OpenCode Agent Picker` в правой боковой области Orca. Панель показывает primary-агентов проекта OpenCode (скрытые и `subagent` отфильтрованы).
3. Если в workspace уже есть Native Chat с начатой сессией, выберите чат при необходимости и нажмите на агента. Смена начнётся сразу, без отдельной кнопки подтверждения. Сессия останется прежней, следующий ход уйдёт новому агенту.
4. Если начатой Native Chat нет, нажмите на агента. Плагин откроет новый Native Chat уже с выбранным агентом, и первое сообщение можно писать сразу.
5. Если чего-то нет, нажмите «Обновить».

## Как это работает

- Orca Host API даёт `workspace.readContext`, `workspace.list`, `agents.list`, события и хранилище плагина. Через `agents.list` для Native Chat приходит провайдерский `sessionId` вида `ses_...` и `terminalId: null`.
- Список агентов worker получает через `opencode debug agents` с `cwd` workspace: так видны кастомные агенты из `.opencode/agents` и `opencode.json` проекта. `opencode api GET /api/agent` на общем сервисе возвращает только агентов из домашнего конфига, поэтому для списка агентов он не подходит.
- Если начатой сессии нет, `picker.startChat` вызывает публичный CLI `orca agent launch --agent opencode --surface chat --focus --worktree path:<path> --json`, находит новую сессию через `GET /api/session` и переводит её на выбранного агента до первого сообщения.
- Текущего агента и смену worker делает через CLI `opencode api`: `GET /api/session`, `GET /api/session/{id}`, `POST /api/session/{id}/agent` с `{"agent":"<id>"}` и поток `GET /api/event`.
- Перед сменой агента worker заново проверяет workspace, что сессия принадлежит Native Chat этого workspace и что агент есть в свежем списке OpenCode. После `POST` он читает сессию и сверяет `agent`.
- Второе ACP-соединение не открывается, новая сессия не создаётся.
- `opencode` запускается через `execFile` с фиксированными аргументами, без shell. Значения пути, id сессии и id агента проверяются и передаются аргументами или JSON.

## Безопасность

- Worker работает как обычный процесс пользователя, без песочницы. Это плата за `trusted-worker` и доступ к OpenCode CLI.
- Панель остаётся изолированной. Она общается с worker только через `plugin.request` и `picker.changed`.
- Плагин не пишет токены сервиса OpenCode, текст промптов и содержимое чатов в логи и storage.
- `storage:own` хранит только выбранный `sessionId` в ключе `picker.selectedChat.<workspaceId>`.

## Разработка

```sh
orca plugin types .          # обновить .orca/types
tsc -p .                     # проверка типов
orca plugin validate .       # manifest и файлы
orca plugin test .           # 43 теста на node:test через orca/testing
orca plugin check .          # рендер панели в тестовом окружении
orca plugin dev watch .      # загрузка в Orca с логами и перезагрузкой
```

Сборки нет: Orca транспилирует `src/worker.ts` и `src/panel.tsx` при загрузке.

## Проверка на этой машине

Проверено 2026-12-27:

- Orca 1.4.324, plugin host API 1.10.
- OpenCode 2.6.7.
- `orca plugin validate .`, `orca plugin check .`, `orca plugin shot`, `tsc -p .`, `orca plugin test .` (43 теста).
- Живой go/no-go: `agents.list` в workspace `LLM_root` вернул для Native Chat `sessionId: ses_d7d39e153ffeH58CyexqxFR1E8`, OpenCode вернул того же агента `build`.
- Одноразовая Native Chat в тестовом workspace: смена `build` на `plan` через `picker.applyAgent`, затем следующий промпт. `sessionId` и история сохранились, после хода OpenCode всё ещё показывал `plan`, Orca не перезаписала режим. Обратная смена на `build` тоже прошла.
- Новый чат без начатой сессии: `picker.startChat` с агентом `plan` открыл Native Chat через `orca agent launch`, нашёл сессию `ses_d47a50705ffefvd3gTdf1JAhdt` и поставил `plan` до первого сообщения. Первое сообщение прошло, сессия осталась на `plan`, история на месте.
- Проект `piddock` с кастомными агентами: `opencode debug agents` с `cwd` проекта вернул `dev-orchestrator` и `product-orchestrator` среди primary-агентов, панель показала их в списке. На временной сессии OpenCode смена на `dev-orchestrator` через API прошла.

Не проверялось вживую:

- отдельный кастомный primary-агент (фильтр и смена покрыты тестами);
- перезапуск Orca с открытым плагином;
- установка на чистом профиле Orca;
- удалённые хосты и WSL.

## Удаление

Для development-плагина:

```sh
orca plugin dev unload .
```

Для установленного плагина:

```sh
orca plugin uninstall <publisher.id>
```

Установщик удаляет файлы плагина, его storage и данные панели. Чаты и история OpenCode при этом не удаляются.

# ADR 0001. Выбор агента OpenCode для Native Chat через плагин Orca

Статус: реализовано в 0.1.0, идёт обкатка  
Дата: 2026-12-27  
Проект: `opencode_agent_picker`

## Контекст

Нужно выбирать агента OpenCode для существующей Native Chat в Orca и сохранять историю чата. Исходники Orca менять нельзя, форк на этом этапе не создаём.

Проверка Orca 1.4.324 (plugin host API 1.10) показала:

- Публичный Plugin API не управляет Native Chat: нет методов чтения и записи config options, смены агента, отправки сообщения в чат и выбора активного чата.
- `workspace.readContext` возвращает id, ветку, имя и терминалы workspace, но не путь. Путь доступен только worker через `workspace.list`.
- `agents.list` возвращает агентов workspace. Живой вызов на Orca 1.4.324 подтвердил: Native Chat с начатой сессией приходит с `terminalId: null`, `agent: "opencode"` и `sessionId` провайдера (`ses_...`), но без выбранного агента OpenCode и config options. Свежий Native Chat без первого сообщения имеет пустой `providerHandleChain` и в `agents.list` не попадает.
- `agent.status.changed` и `workspace.changed` помогают обновлять состояние, но не сообщают выбранного агента и активный чат.
- `terminal.sendText` работает только с терминалами. У Native Chat терминала нет.
- Внутренний вызов ACP `session/set_config_option` есть в основном процессе Orca, но плагинам он не доступен.

Проверка OpenCode 2.6.7 на этой машине показала:

- Native Chat Orca хранит провайдерский id `ses_...` в цепочке `providerHandleChain`.
- `opencode api GET /api/agent` даже с `location[directory]=<path>` возвращает только агентов домашнего конфига и не видит `.opencode/agents` проекта. Кастомные агенты проекта (`dev-orchestrator`, `product-orchestrator` в `piddock`) видны через `opencode debug agents` с `cwd` workspace.
- `POST /api/session/{sessionID}/agent` принимает id кастомного агента проекта (проверено на временной сессии с `dev-orchestrator`).
- `GET /api/session/{sessionID}` возвращает текущего агента сессии.
- `POST /api/session/{sessionID}/agent` с телом `{"agent":"<Agent.ID>"}` меняет агента той же сессии со следующего вызова модели.
- Поток `/api/event` содержит событие `session.agent.selected`.
- ACP OpenCode поддерживает `session/set_config_option` с `configId: "mode"` и `session/set_mode`.

Главное ограничение: Native Chat в Orca не показывает, какой чат сейчас открыт у пользователя. Если Native Chat несколько, выбор сессии остаётся в панели плагина. Встроить выбор прямо в элемент управления чатом через публичный Plugin API тоже нельзя, панель живёт в боковой области Orca.

## Решение

Реализуем вариант B: плагин Orca с `execution: "trusted-worker"`, Custom Panel на компонентах и worker на TypeScript.

Плагин делает три вещи:

1. Показывает агентов проекта OpenCode для текущего локального workspace.
2. Показывает Native Chat этого workspace и текущего агента выбранной сессии.
3. Меняет агента выбранной Native Chat через OpenCode HTTP API в том же `ses_...`, без нового ACP-соединения и без создания новой сессии.

Orca Plugin API даёт workspace, путь, список чатов и события. OpenCode API отдаёт список агентов, чтение и смену текущего агента. Исходники Orca не меняются.

## Границы первой версии

Входит:

- локальные workspace на этой машине (`hostId` равен `local` или пустой);
- Native Chat Orca с агентом `opencode` и установленным OpenCode 2.x;
- агенты OpenCode с `mode !== "subagent"` и `hidden !== true`;
- несколько Native Chat в workspace, выбор чата в панели;
- сохранение выбранной сессии в приватном хранилище плагина;
- понятные ошибки, если OpenCode не установлен, workspace удалённый, сессия не найдена или API недоступен.

Не входит:

- показ выбора внутри самого окна чата, для этого нужно менять Orca;
- SSH, WSL и paired runtime, где сервис OpenCode работает не на desktop;
- терминальные агенты и `terminal.sendText`;
- создание сессии OpenCode в обход Native Chat, смена провайдера и смена модели;
- автоматическое определение активного Native Chat, такого поля у Orca нет.

## Архитектура

### Manifest

- `execution`: `trusted-worker`
- `pluginApi`: `1`
- `engines.orca`: `>=1.4.324` на время обкатки, снижать после отдельных проверок старых версий
- `contributes.panels`: одна панель `opencode-agent-picker`, `ui: "components"`
- `contributes.events`: `agent.status.changed`, `workspace.changed`
- `main`: worker на TypeScript
- `capabilities`: `workspace:read`, `agent:read`, `storage:own`
- `terminal:send` не запрашиваем

### Компоненты

- `src/worker.ts`: активация worker, обработчики `orca.panels.handle`, подписка на события Orca и OpenCode.
- `src/opencode/client.ts`: адаптер OpenCode, методы `listAgents`, `listSessions`, `getSession`, `switchAgent`, `watchAgentEvents`; запуск CLI через `execFile` с фиксированным набором аргументов, без shell.
- `src/orca/launcher.ts`: запуск нового Native Chat через публичный CLI `orca agent launch`.
- `src/picker.ts`: сборка состояния, смена агента, выбор чата и запуск нового чата с агентом.
- `src/protocol.ts`: типы запросов и событий между панелью и worker.
- `src/panel.tsx`: минимальная компонентная панель: список агентов, выбор чата только при нескольких Native Chat, состояния загрузки и ошибок.
- `src/*.test.ts`, `src/opencode/*.test.ts`, `src/orca/*.test.ts`: тесты адаптеров, запуска, сборки состояния, worker и панели.

### Контракт панели и worker

`picker.load`  
Вход: `{}`  
Выход: `{ workspace, chats, agents, selectedChatId, currentAgentId, error, opencodeVersion, ignoredChats, updatedAt }`

`picker.selectChat`  
Вход: `{ sessionId: string }`  
Выход: обновлённое состояние панели

`picker.applyAgent`  
Вход: `{ sessionId: string, agentId: string }`  
Выход: `{ ok: boolean, currentAgentId?: string, errorCode?: string, message?: string }`

`picker.startChat`  
Вход: `{ agentId: string }`  
Выход: `{ ok: boolean, sessionId?: string, agentId?: string, errorCode?: string, message?: string }`

Событие worker для панели: `picker.changed` с обновлённым состоянием.

### Поток данных

1. Панель вызывает `picker.load`.
2. Worker берёт `workspace.readContext`, получает `workspaceId`.
3. Worker вызывает `workspace.list`, находит `path` и `hostId`.
4. Worker вызывает `opencode debug agents` с `cwd` workspace и фильтрует агентов (`mode !== "subagent"`, `hidden !== true`). `/api/agent` на общем сервисе для этого не подходит: он не видит проектную конфигурацию.
5. Worker вызывает `agents.list({ workspaceId })`, оставляет Native Chat с `terminalId === null`, `agent === "opencode"` и заполненным `sessionId`. Шаг зависит от go/no-go в T0.3: живой вызов должен вернуть именно `ses_...`, а не UUID Orca и не `null`.
6. Worker читает текущего агента каждой сессии через `GET /api/session/{sessionId}`. Список сессий ограничен разумным числом, запросы идут параллельно с лимитом.
7. Панель показывает workspace, чат, текущего агента и доступные агенты OpenCode.
8. При смене worker заново получает список агентов для того же пути, проверяет `agentId`, вызывает `POST /api/session/{sessionId}/agent`, затем подтверждает результат через `GET /api/session/{sessionId}`.
9. Если начатой сессии нет, клик по агенту вызывает `picker.startChat`: worker запоминает список сессий OpenCode, запускает `orca agent launch --agent opencode --surface chat --focus --worktree path:<path> --json`, ждёт появления новой сессии в `GET /api/session`, переводит её на выбранного агента через `POST /api/session/{id}/agent` и подтверждает через `GET /api/session/{id}`. Первое сообщение уходит уже новому агенту.
10. События Orca и OpenCode помечают кэш устаревшим и запускают обновление состояния, worker отправляет `picker.changed` в панель.

### Работа с OpenCode

Для первой версии используем OpenCode HTTP API через CLI `opencode api` и `execFile`. Это избавляет плагин от хранения токена сервиса и ручного чтения `service.json`.

Ограничения адаптера:

- все аргументы фиксированные, путь и id передаются как отдельные аргументы без склейки в строку команды;
- id агента проверяется по свежему списку OpenCode для того же каталога;
- id сессии проверяется по списку Native Chat, полученному от Orca в этом же workspace;
- лимит времени на вызов, отмена по сигналу, понятная ошибка при отсутствии `opencode` в `PATH`;
- версия OpenCode проверяется лениво при первой операции и кэшируется; несовместимый CLI возвращает понятную ошибку;
- прямой HTTP fallback с токеном сервиса в 0.1.0 не реализован: все вызовы идут через CLI `opencode api`, токен в плагине не хранится.

## Безопасность

- Плагин работает в профиле `trusted-worker`: worker не в песочнице, запускается от имени пользователя и требует одобрения установки. Это осознанная плата за доступ к OpenCode.
- Панель остаётся в изолированном frame и не имеет сети и файловой системы. Она общается с worker только через `plugin.request` и `orca.on`.
- Worker проверяет, что workspace локальный, а сессия принадлежит этому workspace.
- Никаких произвольных команд из панели. `execFile` получает только проверенные значения из списка OpenCode и Orca. Для нового чата аргументы `orca agent launch` фиксированные, путь workspace передаётся отдельным аргументом `--worktree path:...` без shell.
- В логах нет текста промптов, путей к ключам и токенов сервиса.
- Manifest просит только `workspace:read`, `agent:read` и `storage:own`.

## Риски и открытые вопросы

- Маппинг Native Chat Orca на `ses_...` через `agents.list.sessionId` подтверждён живым вызовом на Orca 1.4.324: для чата в `LLM_root` пришёл `ses_d7d39e153ffeH58CyexqxFR1E8`, совпавший с сессией OpenCode. Запасной путь через внутреннюю SQLite Orca не понадобился.
- Свежий Native Chat без первого сообщения имеет пустой `providerHandleChain` и не попадает в `agents.list`. Поэтому при отсутствии начатой сессии клик по агенту открывает новый Native Chat через `orca agent launch --surface chat --focus`: у такого чата сессия OpenCode появляется сразу, агент ставится до первого сообщения. Старый пустой черновик остаётся отдельной вкладкой. Новый чат не появляется в `agents.list` до первого сообщения, после него панель его видит.
- `/api/agent` на общем сервисе OpenCode не видит проектных кастомных агентов, поэтому список агентов идёт через отладочную команду `opencode debug agents` с `cwd` workspace. Отладочная команда может измениться в следующих версиях OpenCode; адаптер и тесты нужно проверять при обновлении OpenCode.
- HTTP API OpenCode помечен как experimental. Нужен слой адаптера и проверка версии, чтобы смена API не ломала панель целиком.
- В `agentSession.options` Orca показывает `interactionMode` как `default`/`plan`, но OpenCode ACP `session/new` отдаёт в `configOptions.mode` все primary-агенты проекта, включая кастомных. Плагин меняет агента через OpenCode API; на живой сессии `plan` после первого сообщения Orca mode не перезаписала. Кастомный primary-агент в первом сообщении вживую не проверялся, только смена через API на временной сессии.
- Активный Native Chat не доступен через Plugin API. В v1 пользователь выбирает чат в панели.
- При смене агента OpenCode может добавить в историю служебное событие `agent-switched`. История и id сессии сохраняются.
- Если OpenCode не найден в `PATH` и не задан `OPENCODE_BIN`, панель покажет ошибку.
- При запуске нового чата OpenCode-сессия определяется по разнице списка сессий workspace до и после `orca agent launch`, потому что Plugin API не связывает id запущенного Orca-чата с `ses_...`. Код отказывается переключать агента, если новых сессий несколько или состав изменился за дополнительную проверку, но одиночная чужая сессия, появившаяся раньше нашей, остаётся теоретической гонкой; для её исключения нужно API Orca с прямой связью чат ↔ сессия.
- Удалённые хосты требуют отдельного решения. Довести задачу до них можно только через CLI на удалённом хосте или через новое API Orca.

## Задачи по итерациям

### Итерация 0. Каркас и проверка OpenCode

- [x] T0.1 Создать каркас плагина в репозитории: manifest, компонентная панель, worker, протокол.
- [x] T0.2 Зафиксировать manifest и capabilities из этого ADR, проверить `orca plugin validate`.
- [x] T0.3 Go/no-go: загрузить dev-плагин с worker, вызвать `agents.list` на workspace с Native Chat и проверить, что `sessionId` равен `ses_...` из OpenCode, а не UUID Orca и не `null`. Без мутаций чата. Отдельно на одноразовой Native Chat проверить команды OpenCode для списка агентов, чтения сессии и смены агента, зафиксировать точный синтаксис `opencode api` и ответы. Если `agents.list` не отдаёт `ses_...`, остановить работу над B, зафиксировать результат и выбрать запасной путь: прототип на чтении внутренней SQLite Orca с пометкой о нестабильности или переход к C.
- [x] T0.4 Заморозить типы протокола `picker.load`, `picker.selectChat`, `picker.applyAgent`, `picker.changed`.
- [x] T0.5 Описать, как проверяется версия OpenCode и наличие нужных методов.

Готово, когда каркас проходит валидацию, а вызовы OpenCode подтверждены на одноразовой сессии без изменения пользовательских чатов.

### Итерация 1. Панель и чтение состояния

- [x] T1.1 Worker получает workspace через `workspace.readContext` и путь через `workspace.list`. Обработать отсутствие workspace и удалённый `hostId`.
- [x] T1.2 Реализовать `OpenCodeClient.listAgents(directory)` через `opencode debug agents` с `cwd` workspace и фильтром `mode !== "subagent"` и `hidden !== true`.
- [x] T1.3 Начинать только после успешного T0.3. Реализовать список Native Chat через `agents.list`, чтение `sessionId` и текущего агента через `GET /api/session/{id}`. Если T0.3 дал `null` или UUID Orca, задачу не начинать до выбранного обходного решения.
- [x] T1.4 Собрать компонентную панель: workspace, выбор чата, список агентов, отметка текущего агента, загрузка, пустое состояние, ошибка, кнопка обновления.
- [x] T1.5 Покрыть тестами адаптер и сборку состояния с подставным OpenCode и подставным Orca.
- [x] T1.6 Проверить панель через `orca plugin validate`, `orca plugin check` и `orca plugin shot` на тестовом workspace.

Готово, когда панель показывает агентов проекта OpenCode и текущего агента Native Chat без изменения сессии.

### Итерация 2. Смена агента и сохранение истории

- [x] T2.1 Реализовать `picker.applyAgent`: свежая проверка workspace, сессии и id агента, вызов `POST /api/session/{id}/agent`, подтверждение через `GET /api/session/{id}`.
- [x] T2.2 Добавить в панель состояние применения, защиту от двойного нажатия и показ новой ошибки без потери списка.
- [x] T2.3 Обработать ошибки: сессия закрыта, агент удалён или отключён, OpenCode недоступен, истёк таймаут, неожиданный ответ API.
- [ ] T2.4 Прогнать сценарий на одноразовой Native Chat: смена `build` на `plan` и на кастомного primary-агента, сохранение id сессии и истории, следующий промпт уходит новому агенту. Частично: `build` ↔ `plan` на одноразовой Native Chat проверены вживую 2026-12-27, кастомный primary-агент покрыт тестами.
- [ ] T2.5 Проверить перезапуск Orca и повторное открытие чата: выбранный агент и история на месте. Вживую не проверялось, чтобы не перезапускать Orca пользователя.
- [x] T2.6 Научить панель открывать новый Native Chat с выбранным агентом до первого сообщения: `picker.startChat` через публичный CLI `orca agent launch` и `GET /api/session` / `POST /api/session/{id}/agent`.

Готово, когда смена агента подтверждается через OpenCode, история и id сессии не меняются, а следующий ход обрабатывает новый агент.

### Итерация 3. События, несколько чатов и устойчивость

- [x] T3.1 Worker подписывается на `agent.status.changed` и `workspace.changed`, сбрасывает кэш и отправляет `picker.changed` в панель.
- [x] T3.2 Добавить обновление по событиям OpenCode `/api/event` (`session.agent.selected`), с запасным обновлением по событиям Orca и ручной кнопкой.
- [x] T3.3 Реализовать выбор и запоминание сессии при нескольких Native Chat, обработку исчезнувшей сессии и нового чата без `sessionId`. Чаты Orca без `sessionId` пропускаются с предупреждением; если валидных чатов нет, запуск нового чата блокируется ошибкой `CHAT_SESSION_ID_UNSUPPORTED`.
- [x] T3.4 Ограничить параллельные запросы, добавить таймауты, отмену и защиту от устаревших ответов.
- [x] T3.5 Показать понятные сообщения для отсутствующего `opencode`, удалённого workspace и недоступного API.

Готово, когда панель сама обновляется после смены агента и статуса чата, корректно работает с несколькими чатами и не зависает при ошибках.

### Итерация 4. Проверка и выпуск

- [x] T4.1 Добавить тесты на проверку id, пути с пробелами, отсутствие shell-подстановки, лимиты и ошибки.
- [x] T4.2 Проверить, что в логи не попадают токены, промпты и лишние данные.
- [x] T4.3 Написать README: установка, разрешения, использование, ограничения, удалённые хосты и откат.
- [ ] T4.4 Прогнать `orca plugin validate`, `orca plugin check`, тесты worker и ручной сценарий на чистом профиле. Частично: validate, check, shot, test и ручной сценарий на рабочем профиле прошли; чистый профиль не проверялся.
- [x] T4.5 Поднять версию до `0.1.0` и зафиксировать результат проверки Orca 1.4.324 и OpenCode 2.6.7.
- [ ] T4.6 Отдельно решить, нужен ли upstream-запрос в Orca для встроенного выбора и поддержки удалённых хостов. Решение открыто.

Готово, когда плагин устанавливается, проходит проверки и выполняет основной сценарий на чистом профиле без правок Orca.

## Общие критерии приёмки

- В Orca установлен плагин без изменений исходников Orca и без форка.
- В панели видны агенты проекта OpenCode для текущего локального workspace.
- Живой вызов `agents.list` подтверждает, что для Native Chat приходит `sessionId` вида `ses_...`.
- В панели виден выбранный Native Chat и его текущий агент.
- Смена агента меняет поведение той же сессии, id сессии и история сохраняются.
- Отдельное ACP-соединение не создаётся, используется OpenCode HTTP API.
- `terminal.sendText` не запрашивается, панель не может запускать произвольные команды.
- Пользователь видит понятную ошибку, если сценарий не поддерживается.

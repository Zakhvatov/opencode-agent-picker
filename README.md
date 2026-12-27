# OpenCode Agent Picker

Плагин Orca для выбора агента OpenCode в Native Chat. Меняет агента в той же сессии `ses_...`, история и id сохраняются. Исходники Orca не меняются.

## Возможности

- Показывает primary-агентов проекта OpenCode, включая кастомных из `.opencode/agents` и `opencode.json`.
- В начатой Native Chat меняет агента сразу по клику, без отдельной кнопки подтверждения.
- Если Native Chat ещё не начата, открывает новый чат через выбранного агента. Первое сообщение сразу уходит этой роли.
- Хранит выбранный чат, если Native Chat в workspace несколько. Выбор чата показывается только в этом случае.
- Обновляется по событиям Orca и OpenCode.

## Ограничения

- Только локальные workspace (`hostId` равен `local` или пустой).
- Только Native Chat с агентом `opencode` и OpenCode 2.x.
- Панель живёт в правой боковой области Orca, в окно чата она не встраивается.
- При запуске нового чата старый пустой черновик остаётся отдельной вкладкой, его можно закрыть.
- Не поддерживаются `opencode2`, терминальные агенты, SSH, WSL и paired runtime.

## Требования

- Orca 1.4.324 или новее.
- OpenCode 2.x в `PATH` или переменная `OPENCODE_BIN`.
- Локальный workspace Orca с Native Chat на агенте `opencode`.

## Установка

Development-плагин:

```sh
orca plugin validate .
orca plugin dev load . --json
orca plugin dev load . --approve <fingerprint>
orca plugin open local.opencode-agent-picker
```

Из GitHub:

```sh
orca plugin install <owner>/<repo>
```

При установке Orca запросит подтверждение. Плагин работает в профиле `trusted-worker` и получает `workspace:read`, `agent:read`, `storage:own`. Доступа к `terminal:send` у него нет.

## Использование

1. Откройте локальный workspace с Native Chat на `opencode`.
2. Откройте панель `OpenCode Agent Picker` в правой боковой области Orca.
3. Нажмите на агента. Если Native Chat уже начата, агент сменится в ней. Если начатой сессии ещё нет, откроется новый Native Chat с выбранным агентом.
4. Если в workspace несколько Native Chat, сначала выберите чат в панели.
5. Если список устарел, нажмите кнопку обновления.

## Разработка

```sh
orca plugin types .
tsc -p .
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin dev watch .
```

Сборки нет: Orca транспилирует `src/worker.ts` и `src/panel.tsx` при загрузке.

ADR: [docs/adr/0001-opencode-agent-picker.md](docs/adr/0001-opencode-agent-picker.md).

## Удаление

```sh
orca plugin dev unload .
```

Для установленного плагина:

```sh
orca plugin uninstall <publisher.id>
```

Чаты и история OpenCode при этом не удаляются.

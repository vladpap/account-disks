# Схема данных системы учёта носителей

Согласовано в тикете [#12 «Схема данных по зафиксированной модели»](https://github.com/vladpap/account-disks/issues/12); готова к написанию миграций.
Основания: карты [#1](https://github.com/vladpap/account-disks/issues/1) и [#8](https://github.com/vladpap/account-disks/issues/8), `GLOSSARY.md`, ADR [0001 — технологический стек](adr/0001-tech-stack.md) (SQLite WAL + Drizzle ORM).

## Общие принципы

- Одна запись в `receipts` — одна партия носителей (одна карточка). «Свои носители» — та же таблица с `kind = 'own_media'`.
- Отдельной сущности «событие» нет: отдача — два поля карточки (`handover_date`, `handover_note`); история действий — `change_log`; сообщения в чат — `outbox`.
- Статусы не хранятся и выводятся: **«в наличии»** — `handover_date` пуста; **«отдан заказчику»** — заполнена; **«удалён»** — `deleted_at` заполнена (виден только администраторам).
- `id` карточки — технический автоинкрементный ключ, наружу как «номер носителя» не выдаётся (решение #2: система номеров не придумывает; для имён носителей есть поле `naming`).

## Таблицы

```sql
CREATE TABLE users (
  telegram_user_id INTEGER PRIMARY KEY,   -- Telegram user id; атрибуция действий (решение #10)
  first_name TEXT NOT NULL,
  username TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0,    -- список администраторов (решение #3); правится через веб-интерфейс
  created_at TEXT NOT NULL                -- UTC, ISO 8601
);

CREATE TABLE projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,   -- нижний регистр, обрезка и схлопывание пробелов (решение #7)
  created_at TEXT NOT NULL,               -- UTC
  created_by INTEGER NOT NULL REFERENCES users(telegram_user_id)
);

CREATE TABLE media_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);
-- seed-миграция: «диск», «LTO-кассета», «HDCAM-кассета», «DVD».
-- Управление — только администраторы через веб-интерфейс: добавление и переименование.
-- Удаление не предусмотрено: карточки ссылаются на id, устаревшая запись безвредна.

CREATE TABLE receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,   -- технический ключ
  kind TEXT NOT NULL CHECK (kind IN ('intake', 'own_media')), -- задаётся при создании, не меняется
  media_type_id INTEGER NOT NULL REFERENCES media_types(id),
  quantity INTEGER NOT NULL CHECK (quantity >= 1),            -- для «своих носителей» обязательно
  project_id INTEGER NOT NULL REFERENCES projects(id),        -- обязателен всегда, в т.ч. у «своих носителей»
  naming TEXT,                            -- свободный текст, необязательно; у «своих носителей» пусто
  intake_date TEXT,                       -- 'YYYY-MM-DD' в Europe/Moscow; NULL только у 'own_media'
  intake_author_id INTEGER REFERENCES users(telegram_user_id), -- NULL только у 'own_media'
  intake_note TEXT,                       -- заметка поступления
  handover_date TEXT,                     -- 'YYYY-MM-DD' в Europe/Moscow; ставится один раз
  handover_author_id INTEGER REFERENCES users(telegram_user_id),
  handover_note TEXT,                     -- заметка отдачи; частичная отдача описывается здесь
  photo_path TEXT,                        -- обязательно при поступлении, у «своих носителей» по желанию
  created_at TEXT NOT NULL,               -- UTC
  deleted_at TEXT,                        -- мягкое удаление (UTC)
  deleted_by INTEGER REFERENCES users(telegram_user_id)
);

CREATE TABLE change_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_id INTEGER NOT NULL REFERENCES receipts(id),
  timestamp TEXT NOT NULL,                -- UTC
  author_id INTEGER NOT NULL REFERENCES users(telegram_user_id),
  action TEXT NOT NULL CHECK (action IN
    ('created', 'handed_over', 'edited', 'deleted', 'restored', 'photo_replaced')),
  field TEXT,                             -- для 'edited' — имя поля; для 'photo_replaced' — 'photo'
  old_value TEXT,                         -- «было»
  new_value TEXT                          -- «стало»
);
-- Только INSERT; UPDATE/DELETE запрещены (на уровне приложения, опционально триггером SQLite).

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL CHECK (event IN ('intake', 'handed_over', 'own_media_handed_over')),
  receipt_id INTEGER NOT NULL REFERENCES receipts(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  telegram_message_id INTEGER,            -- id отправленного сообщения в Telegram
  created_at TEXT NOT NULL,               -- UTC
  sent_at TEXT,
  UNIQUE (receipt_id, event)              -- защита «одного сообщения на событие»
);
```

Рекомендуемые индексы: `receipts(project_id)`, `receipts(handover_date)`, `change_log(receipt_id)`, `outbox(status)`.

## Инварианты карточки

- `kind = 'intake'` ⇒ `intake_date` и `intake_author_id` заполнены; `kind = 'own_media'` ⇒ оба пусты. `kind` не меняется после создания.
- Отдача отмечается один раз: если `handover_date` заполнена, новая отметка отклоняется (решение #7).
- Частичная отдача не меняет `quantity` и не создаёт записей — описывается в `handover_note` (глоссарий).
- Переименование проекта — каскадом по `project_id`; в журнал не пишется (журнал по глоссарию только про карточку).

## Жизненный цикл

- **Поступление** (участник, mini app): проект (новый создаётся здесь), тип из справочника, количество, именование и заметка (необязательные), фото (обязательно). Даты и автор проставляются автоматически (сегодня по Москве). В одной транзакции: строка `receipts`, запись `change_log` («created»), строка `outbox` («intake»).
- **Отдача** (участник, mini app): только карточка «в наличии». `handover_date` = сегодня автоматически, `handover_author_id`, `handover_note`. В той же транзакции — `change_log` («handed_over») и `outbox` («handed_over»).
- **«Свои носители»** (участник, короткая форма): тип, количество, проект (только выбор из существующих), заметка отдачи, фото по желанию. Дата отдачи — сегодня; карточка рождается сразу «отдан заказчику» (решения #6, #7). В транзакции — `change_log` («created») и `outbox` («own_media_handed_over»). Именование у «своих носителей» не заполняется.
- **Исправление** (администратор, веб-интерфейс): любое поле, включая даты; каждое изменённое поле — отдельная строка `change_log` («edited») с «было → стало».
- **Удаление и восстановление** (администратор): мягкое удаление (`deleted_at`, `deleted_by`); восстановленные карточки возвращаются в реестр. Записи «deleted» / «restored» — в журнале. Удалённые карточки и общий журнал видны только администраторам (решение #3).

## Даты и часовой пояс

- Бизнес-даты (`intake_date`, `handover_date`) — календарная дата 'YYYY-MM-DD' в **Europe/Moscow**; «сегодня» вычисляется по московскому времени, независимо от времени сервера.
- Все технические метки (`created_at`, `timestamp`, `deleted_at`, `sent_at`) — **UTC**, ISO 8601.

## Фото на диске VPS

- Одно фото на карточку. Хранится на диске VPS (решение пользователя); в карточке — относительный путь `photo_path`.
- Организация файлов: `photos/<год-месяц>/<uuid>.<расширение>` — папка по месяцу, имя-uuid исключает коллизии.
- Ограничения при загрузке: **≤ 10 МБ, jpeg или png** (совпадает с лимитом Bot API на отправку фото — решение #9; иначе уведомление с фото не уйдёт).
- При поступлении фото обязательно; при отдаче уведомление ссылается на то же фото; у «своих носителей» фото необязательно (решение #7).
- Администратор может **заменить** фото: старый файл удаляется с диска, в журнал пишется «photo_replaced».

## Уведомления в чат (outbox)

Три события (решение #5): `intake` — «Поступило · проект „X“»; `handed_over` — «Отдано · <тип> проект „X“»; `own_media_handed_over` — «Отданы свои носители · <тип> проект „X“» (формулировка третьего события — предложение по образцу #5; в решении #5 зафиксированы только первые две).

- Сообщение = фото (если есть) + одна строка события; одно сообщение на событие, старые не редактируются.
- Строка `outbox` создаётся в одной транзакции с действием; бот отправляет с ретраями, при 429 ждёт `retry_after` (решение #9: ≤ 20 сообщений/мин в группу, ≤ 1/сек в чат). Это гарантирует доставку даже при рестартах процесса.

## Чего в схеме нет сознательно

- Членства в чате — проверяется на лету через `getChatMember` (решение #10).
- Отдельного поля статуса — статусы выводятся из дат.
- Отдельной сущности «событие» — история в `change_log`, доставка в `outbox`.
- Физического удаления — только мягкое (решение #3).
- Журналирования переименований проектов — журнал по глоссарию только про карточку.
- Заказчиков — вне карты #1 (out of scope).

## Не схема, но рядом

- Первый администратор задаётся вручную (seed), дальше список администраторов управляется через веб-интерфейс.
- Идентификатор чата группы — конфигурация среды, не таблица.
- Бэкапы файла БД и фото — эксплуатационная тема (туман карты #8: «Эксплуатация после запуска»).
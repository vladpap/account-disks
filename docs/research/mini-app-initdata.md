# Аутентификация пользователя Telegram Mini App на своём бэкенде

Результат исследования по тикету #10 (карта — тикет #8).
Дата проверки источников: **16.12.2026** (Europe/Moscow).

Примечание о доступности источников: прямое обращение к core.telegram.org исходно завершалось ошибкой соединения; в день проверки (после включения VPN) страницы были успешно загружены через `curl` и прочитаны целиком. Все факты ниже, помеченные как проверенные, взяты из официально загруженных страниц:

- [Telegram Mini Apps (core.telegram.org/bots/webapps)](https://core.telegram.org/bots/webapps)
- [Bot API (core.telegram.org/bots/api)](https://core.telegram.org/bots/api)

Страница [core.telegram.org/bots/examples/known-methods](https://core.telegram.org/bots/examples/known-methods) на дату проверки возвращала «Page not found» (404); актуальная документация по Mini Apps находится на `/bots/webapps`.

## 1. Краткий ответ

1. `initData` — это query-строка полей, которые Telegram передаёт мини-приложению. Проверка подлинности: собрать `data_check_string` из всех полей (кроме `hash`), отсортированных по алфавиту, в формате `key=<value>`, разделённых переводом строки (0x0A); вычислить `secret_key = HMAC_SHA256(bot_token, "WebAppData")`; сверить `hex(HMAC_SHA256(data_check_string, secret_key))` с полем `hash`. Дополнительно проверить `auth_date` на свежесть.
2. В `initData` приходят: `user` (id, имена, username, язык, признаки premium и др.), `auth_date`, `query_id`, при запуске из группы/канала — контекст чата (`chat_type`, `chat_instance`), при запуске через attachment menu — объект `chat`. **Телефона пользователя в `initData` нет.** Стабильный идентификатор человека — `user.id`.
3. Членство в чате проверяется методом Bot API `getChatMember(chat_id, user_id)`: он возвращает `ChatMember` со статусом (`creator`, `administrator`, `member`, `restricted`, `left`, `kicked`). Официальная оговорка: метод **гарантированно работает для других пользователей, только если бот — администратор чата**. Альтернатива/дополнение — апдейты `chat_member` (тоже требуют прав администратора бота и явного указания `chat_member` в `allowed_updates`).
4. Для нашего решения (#4: вход через закреплённое сообщение в чате, доступ по членству): кнопки `web_app` в группах **не работают** (официально «available in private chats only»), поэтому вход из закреплённого сообщения — это **прямая ссылка** `https://t.me/<botusername>/<appname>` (с параметром `startapp`). Дальше бэкенд: проверяет подпись `initData` → берёт `user.id` → вызывает `getChatMember` для нашего чата → по результату выдаёт сессию и права. Это полностью совместимо с решением #4 и с атрибуцией каждого действия конкретному человеку.

## 2. Что приходит в `initData` (проверено по /bots/webapps)

Официальный объект `WebAppInitData` — «данные, передаваемые мини-приложению при открытии»; пуст, если приложение запущено с клавиатной кнопки или из inline-режима. Поля (полная официальная таблица):

| Поле | Тип | Описание (по док.) |
|---|---|---|
| `query_id` | String | Опционально. Уникальный идентификатор сессии мини-приложения, нужен для `answerWebAppQuery`. |
| `chat_join_request_query_id` | String | Опционально. Для сценария заявок на вступление в чат. |
| `user` | WebAppUser | Опционально. Данные текущего пользователя. |
| `receiver` | WebAppUser | Опционально. Партнёр по чату; только приватные чаты и attachment menu. |
| `chat` | WebAppChat | Опционально. Данные чата; возвращается для супергрупп, каналов и групп — только при запуске из attachment menu и при заявках на вступление. |
| `chat_type` | String | Опционально. Тип чата, из которого открыто приложение (`sender`/`private`/`group`/`supergroup`/`channel`); только для прямых ссылок (direct links). |
| `chat_instance` | String | Опционально. Глобальный идентификатор чата, из которого открыто приложение; только для прямых ссылок. |
| `start_param` | String | Опционально. Значение параметра `startapp` из ссылки. |
| `can_send_after` | Integer | Опционально. Время в секундах до возможности отправки через `answerWebAppQuery`. |
| `auth_date` | Integer | Unix-время открытия формы. |
| `hash` | String | Хэш всех переданных параметров — для проверки подлинности сервером бота. |
| `signature` | String | Подпись всех параметров (кроме `hash`) — для проверки третьими лицами (Ed25519). |

`WebAppUser` (проверено): `id` (Integer, уникальный идентификатор, до 52 значащих бит), `is_bot`, `first_name`, `last_name` (опц.), `username` (опц.), `language_code` (опц.), `is_premium` (опц.), `added_to_attachment_menu` (опц.), `allows_write_to_pm` (опц.), `photo_url` (опц.). **Телефон в списке полей отсутствует** — привязываться к телефону нельзя.

`WebAppChat` (проверено): `id`, `type` (`group`/`supergroup`/`channel`), `title`, `username` (опц.), `photo_url` (опц.).

Сложные типы в query-строке представляются как JSON-объекты (цитата: «Complex data types are represented as JSON-serialized objects»).

## 3. Алгоритм проверки подписи `initData` (проверено по /bots/webapps, раздел «Validating data received via the Mini App»)

Официальный порядок:

1. Данные приходят из `Telegram.WebApp.initData` как query-строка пар «поле-значение»; их отправляют на бэкенд бота.
2. Целостность проверяется сравнением полученного параметра `hash` с hex-представлением подписи HMAC-SHA-256 строки `data_check_string`, вычисленной секретным ключом.
3. **Секретный ключ**: `secret_key = HMAC_SHA256(<bot_token>, "WebAppData")` — то есть HMAC-SHA-256, где ключ — константная строка `WebAppData`, а подписываемое сообщение — токен бота. Дословно из док.: «the secret key, which is the HMAC-SHA-256 signature of the bot's token with the constant string WebAppData used as a key».
4. **Строка проверки**: `data_check_string` — цепочка всех полученных полей, отсортированных по алфавиту, в формате `key=<value>`, разделённая переводом строки (0x0A). Пример из док.: `auth_date=<auth_date>\nquery_id=<query_id>\nuser=<user>`.
5. Сравнение (псевдокод из док.):

```text
secret_key = HMAC_SHA256(<bot_token>, "WebAppData")
if (hex(HMAC_SHA256(data_check_string, secret_key)) == hash) {
  // данные от Telegram
}
```

6. Дополнительно рекомендуется проверять `auth_date` (Unix-время получения данных мини-приложением), чтобы не принимать устаревшие данные.

Нюансы:

- **Официальная документация не задаёт конкретный срок годности `auth_date`** — только рекомендацию его проверять. (Проверено: в разделе нет значения TTL.) «24 часа по умолчанию» — это convention библиотеки tma.js (проверено по [docs.telegram-mini-apps.com](https://docs.telegram-mini-apps.com/packages/tma-js-init-data/validating)), а не норма Telegram; для нашего бэкенда разумно задать свой порог, например 5–15 минут.
- Поле `hash` в `data_check_string` не входит (это подпись, а не данных).
- Для нашего случая (бэкенд и бот на одном VPS, токен бота наш) хватает проверки по токену. Есть и проверка для третьих лиц через Ed25519-подпись (`signature`) и публичные ключи Telegram (проверено: production-ключ `e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d`, hex) — нам не нужна.
- Сравнение хэшей должно быть в constant-time (стандартная практика HMAC-проверок; в док. не указано — помечаю как инженерную рекомендацию, а не факт из док.).

## 4. Проверка членства в чате «Учет материалов Ника Диджитал» (проверено по /bots/api)

Метод **`getChatMember(chat_id, user_id)`** — «Use this method to get information about a member of a chat. The method is only guaranteed to work for other users if the bot is an administrator in the chat.»

- Возвращает объект `ChatMember`; поддерживаются 6 статусов: `ChatMemberOwner`, `ChatMemberAdministrator`, `ChatMemberMember`, `ChatMemberRestricted`, `ChatMemberLeft`, `ChatMemberBanned`.
- Членство = статус `creator`/`administrator`/`member` (практический вывод из таблицы статусов; сама док. не даёт единого предиката «is member»).
- **Ключевое следствие для нас**: бот должен быть администратором чата «Учет материалов Ника Диджитал» (10 участников), иначе гарантированной проверки чужого членства нет. Это требование нужно зафиксировать в эксплуатации.

Альтернативный/дополнительный канал — апдейт **`ChatMemberUpdated`** (поля: `chat`, `from`, `date`, `old_chat_member`, `new_chat_member`, `invite_link`, `via_join_request`, ...). Условие получения (дословно из док. про поле `chat_member` апдейта `Update`): «The bot must be an administrator in the chat and must explicitly specify "chat_member" in the list of allowed_updates». Это позволяет отзывать доступ при выходе/кике из чата без ожидания следующего логина.

Важно про контекст чата: при запуске по прямой ссылке из группы `initData` несёт только `chat_type` и `chat_instance` (идентификатор чата), но не `chat_id` и не объект чата. Поэтому надёжная схема для нас — не доверять контексту запуска, а проверять `getChatMember(chat_id = идентификатор нашего чата, user_id = user.id из проверенного initData)`. `chat_id` нашего чата храним у себя как конфигурацию.

## 5. Вход через закреплённое сообщение в чате (проверено по /bots/webapps и /bots/api)

- Кнопки `web_app` (и `KeyboardButton`, и `InlineKeyboardButton`) официально работают **только в приватных чатах** с ботом: «Available only in private chats between a user and the bot» (проверено в описании `InlineKeyboardButton.web_app` и `KeyboardButton.web_app` на /bots/api). Значит, в закреплённом сообщении группы нельзя вставить кнопку, запускающую мини-приложение.
- Рабочий вариант — **прямые ссылки (Direct Link Mini Apps)**: «Mini App Bots can be launched from a direct link in any chat»; пример из док.: `https://t.me/botusername/appname?startapp=command`. Приложение, открытое по прямой ссылке, «aware of the current chat context» (`chat_type`, `chat_instance`), но не имеет доступа к чату (не читает и не отправляет сообщения).
- В закреплённое сообщение размещаем текст со ссылкой вида `https://t.me/<bot_username>/<app_name>`; при необходимости `?startapp=...` для передачи контекста.
- Альтернативные точки входа (тоже проверено на /bots/webapps): основная мини-приложение-кнопка в профиле бота (Main Mini App), menu button бота, attachment menu (доступно только крупным рекламодателям, кроме тестовой среды). Для сценария «вход из чата» прямая ссылка в закреплённом сообщении — правильный путь.

## 6. Как это ложится на решение #4 и наш бэкенд

Решение #4 (вход через закреплённое сообщение, доступ по членству в чате) технически реализуем так:

1. **Вход**: закреплённое сообщение в «Учет материалов Ника Диджитал» со ссылкой `https://t.me/<bot>/<app>`. Пользователь открывает мини-приложение, фронтенд отправляет `Telegram.WebApp.initData` на бэкенд (наш VPS, там же бот — один процесс/сервис, токен бота уже на сервере).
2. **Аутентификация**: бэкенд проверяет `hash` по алгоритму из §3 (секретный ключ из токена бота и строки `WebAppData`), проверяет свежесть `auth_date`, извлекает `user.id` (основной идентификатор; `username` — опционален и может отсутствовать/меняться, телефон не приходит).
3. **Авторизация по членству**: `getChatMember(chat_id=наш чат, user_id=user.id)`; доступ — при статусах `creator`/`administrator`/`member`. Бот должен быть администратором чата (см. §4).
4. **Права**: список администраторов храним в нашей системе (решение по правам доступа), управляется через веб-CRM; в Telegram-части — только регистрация/членство. Каждый авторизованный участник может фиксировать события; редактирование/удаление — только админ из нашего списка.
5. **Атрибуция и журнал**: каждое действие привязано к `user.id` из проверенного `initData`; в неизменяемом журнале изменений пишем автора (`user.id`, а для отображения — `first_name`/`username` на момент действия) и время.
6. **Отзыв доступа**: при выходе/кике пользователя из чата желателен отзыв сессии — через апдейт `chat_member` (админ-права бота + `allowed_updates`) либо повторная проверка `getChatMember` при каждом чувствительном действии (по GLOSSARY: «членство в чате проверяется в момент действия»).

Ограничение, которое нужно принять к сведению: проверка членства — это внешний вызов Bot API на каждое действие (или сессия с повторной проверкой). Для чата на 10 участников и одного VPS это несущественная нагрузка.

## 7. Непроверенное / что не удалось подтвердить официально

- **Срок годности `auth_date`**: в официальной документации конкретный TTL не указан (только рекомендация проверять поле). «1 день» — значение по умолчанию библиотеки tma.js, проверено только по её документации, не по Telegram.
- **Страница /bots/examples/known-methods**: на 16.12.2026 возвращает 404; фактического содержания проверить не удалось.
- **Точное поведение `getChatMember` для бота без прав администратора**: док. формулирует только гарантию («only guaranteed ... if the bot is an administrator»); что именно вернётся/откажет ли API боту-не-админу, в док. не описано — непроверено.
- **Constant-time сравнение хэшей** — инженерная рекомендация, не факт из документации Telegram.
- Страница [core.telegram.org/bots/faq](https://core.telegram.org/bots/faq) проверена: упоминаний Mini Apps/initData на ней нет (проверено grep'ом по тексту).

## Источники

1. Telegram Mini Apps — https://core.telegram.org/bots/webapps (разделы «Validating data received via the Mini App», «Validating data for Third-Party Use», «WebAppInitData», «WebAppUser», «WebAppChat», «Direct Link Mini Apps», «Launching Mini Apps from the Attachment Menu», «Initializing Mini Apps»). Проверено 16.12.2026, загрузка через curl (VPN), полный текст страницы.
2. Bot API — https://core.telegram.org/bots/api (методы `getChatMember`, `getChatMemberCount`; объекты `ChatMember` и его 6 типов, `ChatMemberUpdated`, `InlineKeyboardButton.web_app`, `KeyboardButton.web_app`, поле `Update.chat_member`). Проверено 16.12.2026.
3. tma.js documentation — https://docs.telegram-mini-apps.com/packages/tma-js-init-data/validating (только для конвенции TTL и примеров ошибок; помечено как не-официальный источник).
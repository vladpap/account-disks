# Telegram Bot API: ограничения для схемы уведомлений

Тикет: [#9 «Telegram Bot API: лимиты отправки, фото и webhook vs polling»](https://github.com/vladpap/account-disks/issues/9)

**Дата проверки: 2026-12-16.**
**Источники (официальная документация, получена прямым запросом, HTTP 200):**

- https://core.telegram.org/bots/faq — раздел «Broadcasting to Users» («My bot is hitting limits, how do I avoid this?», «How can I message all of my bot's subscribers at once?»), раздел «Handling Media»
- https://core.telegram.org/bots/api — методы `sendPhoto`, `getUpdates`, `setWebhook`, `close`; объекты `ResponseParameters`, `InputFile`; раздел «Sending files»
- https://core.telegram.org/bots/webhooks — «Marvin's Marvellous Guide to All Things Webhook»

Все цифры ниже приведены дословно по указанным страницам; ничего не взято из сторонних источников. Факты, которых в официальной документации нет, помечены явно.

## Контекст сценария

Бот в рабочей группе «Учет материалов Ника Диджитал» (~10 участников) отправляет по одному сообщению на событие: фото (хранится на нашем сервере) + одна строка текста. Три типа событий. Вся система — один небольшой VPS (Ubuntu, 2–4 GB RAM). Бот по сути **только отправляет** уведомления; входящие апдейты (команды) — под вопросом.

## 1. Rate limits на отправку сообщений

Официальная формулировка (FAQ, «My bot is hitting limits, how do I avoid this?»):

| Уровень | Лимит (дословно из FAQ) |
|---|---|
| Один чат (личный) | «In a single chat, avoid sending more than one message per second. We may allow short bursts that go over this limit, but eventually you'll begin receiving 429 errors.» — не более 1 сообщения/сек, короткие всплески допускаются, затем начинаются ошибки 429. |
| Группа | «In a group, bots are not be able to send more than 20 messages per minute.» — не более **20 сообщений в минуту** в группу. |
| Массовая рассылка (broadcast) | «For bulk notifications, bots are not able to broadcast more than about 30 messages per second, unless they enable paid broadcasts.» — около **30 сообщений/сек** глобально на рассылку. |
| Платная рассылка (paid broadcasts) | До **1000 сообщений/сек**; каждое сообщение сверх бесплатных 30/сек стоит **0,1 Telegram Stars**; фича доступна ботам с ≥100 000 месячных активных пользователей (FAQ, «How can I message all of my bot's subscribers at once?»). |

**Для нашей схемы:** мы пишем в одну группу, поэтому связывающее ограничение — **20 сообщений/минуту на группу** (и 1/сек на чат при отправке кому-либо лично). Глобальный лимит ~30/сек относится к массовой рассылке разным адресатам и к нам практически не относится. При трёх типах событий и ручном/редком темпе событий мы на порядок ниже лимита; специальный троттлинг не нужен, но обрабатывать 429 всё равно следует (см. раздел 4).

Отдельного «per-group» лимита, отличного от «In a group», документация не даёт — это один и тот же лимит 20/мин.

## 2. Фото: размер и отправка с подписью

Метод `sendPhoto` (API, описание параметра `photo`):

- «The photo must be at most **10 MB** in size. The photo's width and height must not exceed **10000** in total. Width and height ratio must be at most **20**.» — загрузка файла: до 10 МБ, сумма сторон ≤ 10000, соотношение сторон ≤ 20.
- Параметр `caption`: «Photo caption …, **0-1024 characters** after entities parsing». Подпись поддерживает `parse_mode` и `caption_entities`.

Раздел «Sending files» (API) — три способа отдать файл:

1. **По `file_id`** (файл уже есть на серверах Telegram): «There are **no limits** for files sent this way.» Тип файла при повторной отправке по `file_id` изменить нельзя; повторная отправка фото по `file_id` отправит все его размеры.
2. **По HTTP URL**: «5 MB max size for photos and 20 MB max for other types of content.» — фото по ссылке: до **5 МБ**.
3. **Multipart-загрузка**: «10 MB max size for photos, 50 MB for other files.» — фото: до **10 МБ**, прочие файлы: до 50 МБ.

Смежные лимиты (FAQ, «Handling Media»):

- `getFile` (скачивание с серверов Telegram): «this will only work with files of up to **20 MB** in size».
- Отправка любых типов файлов ботом: «up to **50 MB** in size … This limit may be changed in the future».

**Фото с подписью одним сообщением — да.** `sendPhoto` принимает `photo` и `caption` в одном вызове и возвращает одно `Message`; отдельной «альбомной» отправки для одного фото с подписью не существует и не требуется. Одна строка текста легко укладывается в 1024 символа.

**Для нашей схемы:** фото хранятся у нас. Варианты:
- отдавать фото по HTTP URL с нашего сервера — тогда файл должен быть ≤ 5 МБ (самый простой путь: один `sendPhoto`, Telegram сам скачает);
- либо загружать multipart'ом (≤ 10 МБ);
- либо один раз загрузить, запомнить `file_id` в нашей БД и дальше слать по `file_id` (без лимита размера) — полезно, если одно и то же фото отправляется повторно.

## 3. Время жизни `file_id`

- FAQ, «Can I count of file_ids to be persistent?»: «**Yes, file_ids can be treated as persistent.**»
- API, «Sending files»: «`file_id` is unique for each individual bot and can't be transferred from one bot to another. `file_id` uniquely identifies a file, but a file can have different valid `file_id`s even for the same bot.»

**Численного TTL в официальной документации не приведено** — это не «невиданный лимит», а именно отсутствие такой цифры в доках; официальная рекомендация — считать `file_id` постоянными. Практический вывод (наше предположение, не цитата): хранить `file_id` в своей БД можно, но закладывать fallback-путь (повторная загрузка файла / отправка по URL) на случай, если файл недоступен, разумно.

## 4. Поведение при HTTP 429

- API, объект `ResponseParameters`, поле `retry_after`: «In case of exceeding flood control, the number of seconds left to wait before the request can be repeated» — в теле ошибки 429 приходит `retry_after` (число секунд ожидания).
- FAQ: при превышении лимитов «you'll begin receiving 429 errors» / «you'll start getting 429 errors».
- Пример из API (метод `close`): «The method will return error 429 in the first 10 minutes after the bot is launched» — 429 используется и не только для флуд-контроля.

**Вывод:** при 429 не ретраить немедленно, а спать `retry_after` секунд и повторить. Для нашей нагрузки (далеко ниже лимитов) 429 возможны только при баге в цикле отправки — ретрай с `retry_after` достаточен.

## 5. Webhook или long polling для одного VPS

Из официальной документации:

- Есть два способа получать апдейты: `getUpdates` (long polling, pull) и `setWebhook` (push). «Please note that it's **not** possible to get updates via long polling while an outgoing Webhook is set» (FAQ; дублируется в Notes метода `getUpdates`).
- Апдейты хранятся на серверах Telegram «not … longer than **24 hours**», пока бот их не получит (API, раздел о выборе способа).
- Требования к webhook (bots/webhooks): доменное имя; IPv4 (IPv6 не поддерживается); входящие POST-запросы подсетей `149.154.160.0/20` и `91.108.4.0/22`; порты только **443, 80, 88, 8443**; TLS 1.2+; сертификат (проверенный или self-signed) с CN/SAN, совпадающим с доменом; цепочка промежуточных сертификатов. При ответе не-2XX Telegram повторяет доставку «after a reasonable number of attempts».
- `setWebhook` принимает `max_connections` (1–100, по умолчанию 40) — ограничение одновременных соединений к вашему серверу.
- `getUpdates`: параметры `offset` (подтверждение апдейтов), `limit` (1–100), `timeout` (секунды long polling; «short polling should be used for testing purposes only»).
- Все запросы к Bot API только по HTTPS: `https://api.telegram.org/bot<token>/METHOD_NAME` (API, «Making requests»).

**Рекомендация для нашего сценария (вывод, основан на цитатах выше):**

1. **Для отправки уведомлений webhook/polling не нужны вообще.** `sendPhoto`/`sendMessage` — исходящие вызовы к `api.telegram.org`; способ доставки апдейтов на них не влияет. Если в v1 бот только шлёт события в группу, вопрос «webhook vs polling» не возникает — нужен один фоновый отправитель.
2. **Если понадобится приём апдейтов** (например, команды управления из той же группы), для одного небольшого VPS проще **long polling**: не нужны домен, TLS-сертификат, открытые входящие порты и настройка сертификата — только исходящее HTTPS-соединение. Webhook потребовал бы домена, валидного TLS 1.2+, открытого порта 443/80/88/8443 и обслуживания сертификата — это лишняя поверхность эксплуатации на одном VPS. Цена long polling при нашей нагрузке (~10 участников, редкие события) пренебрежимо мала.
3. Компромисс, если webhook всё же захотим: `max_connections=1`, `secret_token` для проверки подлинности (FAQ рекомендует secret path/secret_token), `allowed_updates` для сужения типов апдейтов.

## Свод для схемы уведомлений

| Вопрос | Ответ (проверено по оф. докам, 2026-12-16) |
|---|---|
| Лимит на группу | ≤ 20 сообщений/мин; ≤ 1 сообщения/сек на чат |
| Глобальный лимит | ~30 сообщений/сек на рассылку (не наш кейс) |
| Макс. фото в `sendPhoto` | multipart ≤ 10 МБ; по URL ≤ 5 МБ; по `file_id` — без лимита; сумма сторон ≤ 10000, соотношение ≤ 20 |
| Фото + подпись одним сообщением | Да: `caption` 0–1024 символа в том же `sendPhoto`, возвращается одно `Message` |
| Время жизни `file_id` | «can be treated as persistent» (FAQ); числового TTL в доках нет |
| При 429 | Ждать `retry_after` секунд из тела ошибки, затем повторить |
| Webhook vs polling на одном VPS | Для отправки — не важно; для приёма апдейтов — long polling проще (нет домена/TLS/портов) |

## Непроверенное

- Численного срока жизни `file_id` в официальной документации **нет** (проверено: FAQ и раздел «Sending files» цифры не содержат); формулировка «persistent» — официальная, но без гарантийного окна.
- Точное поведение «short bursts» выше 1 сообщения/сек (сколько именно и как долго) — в FAQ только качественная формулировка «may allow short bursts», чисел нет.
- Точное число повторных попыток доставки webhook при не-2XX — в доках «a reasonable number of attempts», без числа.

Всё остальное в этом документе проверено непосредственно по core.telegram.org 2026-12-16.
# GEMINI.md — Инженерный контекст `finance_app`

## 1. Обзор
Семейное Mobile-First PWA для учёта личных финансов вдвоём: **Google Sheets** (БД) + **Google Apps Script Web App** (`gas/Code.gs`) + **Zero-Build Static PWA** (`web/`). Подробная документация сервиса и деплоя — в `README.md`.

## 2. Google Таблица (БД)
- **Spreadsheet ID:** `1rgZ42c3rx3Js1tFoicH_pcw3lBGzUsoiJz5UHOFfnoE`
- **URL:** `https://docs.google.com/spreadsheets/d/1rgZ42c3rx3Js1tFoicH_pcw3lBGzUsoiJz5UHOFfnoE/edit`
- **Локаль / TZ:** `ru_RU` / `Europe/Moscow`. Из-за `ru_RU` формулы на `Dashboard` через Sheets API используют `;` как разделитель аргументов.
- **Листы и Sheet ID:**
  - `Dashboard` (`0`) — `B1` = `YYYY-MM` (`@`), формульная сводка `SUMIFS`/`COUNTIFS`.
  - `Debts` (`101`): `id, name, amount, is_mortgage, sort_order, is_active, note, updated_at`
  - `Templates` (`102`): `id, period, day, title, default_amount, sort_order, is_active`
  - `Regular` (`103`): `id, month, period, kind, day, title, amount, status, sort_order, updated_at`
  - `Extra` (`104`): `id, month, period, kind, title, amount, status, note, created_at, updated_at`

## 3. Ключевые технические инварианты
- **Защита типов в Sheets:** строковые колонки (`id`, `month`, `period`, `kind`, `status`, `created_at`, `updated_at`) всегда пишутся с форматом `@`, чтобы Sheets не превращал `"5-20"` или `"2027-01"` в даты. Чтение в `Code.gs` — гибридное (`getValues()` для чисел/булевых + `getDisplayValues()` для строк).
- **Неотрицательные суммы:** `amount` и `default_amount` всегда `>= 0` (в `Extra` допустимо `null`/`""` для черновика без суммы); знак задаётся через `kind` (`salary`/`expense` или `expense`/`income`).
- **Справочники enum:**
  - `period`: `'5-20' | '20-5'` (в `Extra` также `'draft'`).
  - `status`: `'pending' | 'reserved' | 'paid'`.
- **Синхронизация двух устройств:**
  - Клиент генерирует UUID v4 (`id`) до отправки → `upsert*` идемпотентны.
  - Построчный поиск по `id` в колонке `A:A` через `createTextFinder(id).matchEntireCell(true)` под `LockService.getScriptLock().tryLock(12000)`.
  - `PropertiesService`: `API_TOKEN` и счётчик `DATA_REV`. `getMonth({ month, knownRev })` при совпадении `knownRev` сразу возвращает `{ unchanged: true }` без чтения листов. Клиент передаёт `knownRev` только если `cachedMonth === month`.
  - Офлайн-очередь в `localStorage` (`fin_v2_queue`) доотправляется через `syncBatch` при `online` и `visibilitychange`.
  - Ссылка-приглашение для второго телефона: `#setup=<base64({url, token})>`, парсится и очищается из URL через `history.replaceState`.

## 4. Ограничения среды и правила изменений
- **Apps Script (`gas/Code.gs`):** нет браузерных API (`URLSearchParams`, `fetch`, `crypto.randomUUID()`, HTTP-заголовков в `doPost`). CORS обходится `POST` с `Content-Type: text/plain;charset=utf-8` и `redirect: 'follow'` на клиенте + проверкой, что ответ не HTML. При обновлении деплоя в GAS всегда делать новую версию в существующем Web App deployment.
- **PWA (`web/`):** чистые ES-модули без сборщика. При добавлении/изменении статических файлов обязательно обновлять `APP_SHELL` и поднимать `CACHE_NAME` в `web/sw.js`.
- **Локальное окружение:** Windows PowerShell 5.1, `node` не установлен в PATH — для локальной проверки и статики использовать Python (`python -m http.server 8080 --directory c:\Tools\finance_app\web`; при локальных HTTP-пробах из Python отключать системный прокси через `urllib.request.ProxyHandler({})`).

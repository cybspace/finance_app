# GEMINI.md — Инженерный контекст `finance_app`

## 1. Обзор
Семейное Mobile-First PWA для учёта личных финансов вдвоём: **Google Sheets** (БД) + **Google Apps Script Web App** (`gas/Code.gs`) + **Zero-Build Static PWA** (`web/`). Подробная документация сервиса и деплоя — в `README.md`.

## 2. Google Таблица (БД)
- **Spreadsheet ID:** `1rgZ42c3rx3Js1tFoicH_pcw3lBGzUsoiJz5UHOFfnoE`
- **URL:** `https://docs.google.com/spreadsheets/d/1rgZ42c3rx3Js1tFoicH_pcw3lBGzUsoiJz5UHOFfnoE/edit`
- **Локаль / TZ:** `ru_RU` / `Europe/Moscow`. Из-за `ru_RU` формулы на `Dashboard` через Sheets API используют `;` как разделитель аргументов.
- **Листы и Sheet ID:**
  - `Dashboard` (`0`) — `B1` = `YYYY-MM` (`@`), формульная сводка `SUMIFS`/`COUNTIFS`.
  - `Debts` (`101`): `id, name, amount, is_mortgage, sort_order, is_active, note, updated_at, debt_type, interest_rate, monthly_payment, payment_day, end_date, grace_end_date, credit_limit, min_payment_pct, last_paid_date`
  - `Templates` (`102`): `id, period, day, title, default_amount, sort_order, is_active`
  - `Regular` (`103`): `id, month, period, kind, day, title, amount, status, sort_order, updated_at`
  - `Extra` (`104`): `id, month, period, kind, title, amount, status, note, created_at, updated_at`

## 3. Ключевые технические инварианты
- **Защита типов в Sheets:** строковые колонки (`id`, `month`, `period`, `kind`, `status`, `created_at`, `updated_at`) всегда пишутся с форматом `@`, чтобы Sheets не превращал `"5-20"` или `"2027-01"` в даты. Чтение в `Code.gs` — гибридное (`getValues()` для чисел/булевых + `getDisplayValues()` для строк).
- **Неотрицательные суммы:** `amount` и `default_amount` всегда `>= 0` (в `Extra` допустимо `null`/`""` для черновика без суммы); знак задаётся через `kind` (`salary`/`expense` или `expense`/`income`).
- **Справочники enum:**
  - `period`: `'5-20' | '20-5'` (в `Extra` также `'draft'`).
  - `status`: `'pending' | 'reserved' | 'paid'`.
  - `debt_type`: `'loan' | 'mortgage' | 'installment' | 'credit_card' | 'other'` (`is_mortgage` синхронизируется автоматически как `debt_type === 'mortgage'`).
- **Синхронизация двух устройств:**
  - Клиент генерирует UUID v4 (`id`) до отправки → `upsert*` идемпотентны.
  - Построчный поиск по `id` в колонке `A:A` через `createTextFinder(id).matchEntireCell(true)` под `LockService.getScriptLock().tryLock(12000)`.
  - `PropertiesService`: `API_TOKEN` (PWA), `TG_BOT_TOKEN` + `TG_ALLOWED_USER_IDS` (Telegram Mini App), и счётчик `DATA_REV`. `getMonth({ month, knownRev })` при совпадении `knownRev` сразу возвращает `{ unchanged: true }` без чтения листов. Клиент передаёт `knownRev` только если `cachedMonth === month`.
  - Авторизация двойная: в Telegram Mini App клиент шлёт `tgInitData` (HMAC-SHA256 проверяется в `Code.gs` вручную без `URLSearchParams`, `auth_date <= 24h`, whitelist `TG_ALLOWED_USER_IDS`); в обычном PWA — `API_TOKEN`.
  - Офлайн-очередь в `localStorage` (`fin_v2_queue`) доотправляется через `syncBatch` (с поэлементной изоляцией ошибок и карантином `fin_v2_failed_ops` против poison pill) при `online` и `visibilitychange`.
  - Автоподключение: `?api=<GAS_URL>` для Telegram `@BotFather` (не конфликтует с `#tgWebAppData=`) и `#setup=<base64({url, token})>` для второго телефона в PWA (очищается через `history.replaceState`).

## 4. Ограничения среды и правила изменений
- **Apps Script (`gas/Code.gs`):** нет браузерных API (`URLSearchParams`, `fetch`, `crypto.randomUUID()`, HTTP-заголовков в `doPost`). CORS обходится `POST` с `Content-Type: text/plain;charset=utf-8` и `redirect: 'follow'` на клиенте + проверкой, что ответ не HTML. При обновлении деплоя в GAS всегда делать новую версию в существующем Web App deployment.
- **PWA (`web/`):** чистые ES-модули без сборщика + `web/js/telegram.js` (ленивая загрузка Telegram WebApp SDK только внутри Telegram WebView, `disableVerticalSwipes`, `safeAreaInset` + `contentSafeAreaInset`, `telegramConfirm`). `sw.js` использует Network-First с таймаутом 2500 мс (`cache: 'no-cache'`, обходит 10-мин кэш GitHub Pages), отдельную `navigate`-ветку (`./index.html`), Cache-First для иконок и bypass для сторонних origin (`telegram.org`, `script.google.com`). При добавлении/изменении статических файлов обязательно обновлять `PRECACHE_ASSETS`, поднимать `CACHE_NAME` в `web/sw.js`, `?v=` в `web/index.html` и `APP_VERSION` в `web/js/ui-settings.js`.
- **Локальное окружение и проверка:** Windows PowerShell 5.1, `node` не установлен в PATH — для автопроверки проекта и CI-гейта используется `python tests/verify_project.py` (stdlib Python 3), для локальной статики — `python -m http.server 8080 --directory c:\Tools\finance_app\web` (при локальных HTTP-пробах из Python отключать системный прокси через `urllib.request.ProxyHandler({})`).
- **Git-процесс (коммит и пуш с валидацией пользователя):**
  1. После внесения правок обязательно запустить `python tests/verify_project.py` и убедиться в `0` ошибок, затем кратко показать пользователю сводку изменений (`git status -s` / `git diff --stat`) и дождаться явного подтверждения на коммит и пуш.
  2. Read-only команды (`git status`, `git diff`, `git log`) выполнять в стандартном режиме. Пишущие и сетевые Git-команды (`git add`, `git commit`, `git push`) в этом окружении на Windows всегда требуют запуска вне песочницы (`BypassSandbox: true`), так как в песочнице блокируется создание `.git/index.lock` и доступ к `github.com`.
  3. Выполнять коммит и пуш раздельными простыми командами без цепочек (`git add -A` → `git commit -m "..."` → `git push`), чтобы каждая команда проходила с первого раза. Если изменялся `gas/Code.gs`, после пуша напомнить обновить существующий Web App deployment в Apps Script (новая версия).

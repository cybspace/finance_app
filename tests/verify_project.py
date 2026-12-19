#!/usr/bin/env python3
"""
Автопроверка целостности и соответствия архитектурному стандарту (ARCHITECTURE_BLUEPRINT.md).
Использует только стандартную библиотеку Python 3.
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import re
import struct
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT_DIR / "web"
GAS_FILE = ROOT_DIR / "gas" / "Code.gs"

errors: list[str] = []
passed: list[str] = []


def ok(msg: str) -> None:
    passed.append(msg)
    print(f"[PASS] {msg}")


def fail(msg: str) -> None:
    errors.append(msg)
    print(f"[FAIL] {msg}", file=sys.stderr)


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def read_png_dimensions(path: Path) -> tuple[int, int] | None:
    data = path.read_bytes()
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    w, h = struct.unpack(">II", data[16:24])
    return w, h


def check_manifest_and_icons() -> None:
    manifest_path = WEB_DIR / "manifest.webmanifest"
    if not manifest_path.is_file():
        fail("web/manifest.webmanifest отсутствует")
        return

    try:
        manifest = json.loads(read_text(manifest_path))
    except json.JSONDecodeError as exc:
        fail(f"Невалидный JSON в web/manifest.webmanifest: {exc}")
        return

    for key in ("start_url", "scope"):
        val = manifest.get(key, "")
        if not isinstance(val, str) or not val.startswith("./"):
            fail(f"manifest.{key} должен быть относительным (./...), сейчас: {val!r}")

    if manifest.get("display") != "standalone":
        fail(f"manifest.display должен быть 'standalone', сейчас: {manifest.get('display')!r}")

    icons = manifest.get("icons")
    if not isinstance(icons, list) or not icons:
        fail("manifest.icons пуст")
    else:
        for entry in icons:
            src = entry.get("src", "")
            if not src.startswith("./"):
                fail(f"Иконка в manifest должна иметь относительный путь: {src!r}")
                continue
            icon_file = (WEB_DIR / src[2:]).resolve()
            if not icon_file.is_file() or icon_file.stat().st_size == 0:
                fail(f"Иконка из manifest не найдена или пуста: {src}")

    expected_pngs = {
        "icon-192.png": (192, 192),
        "icon-512.png": (512, 512),
        "apple-touch-icon.png": (180, 180),
    }
    for fname, expected_size in expected_pngs.items():
        p = WEB_DIR / fname
        if not p.is_file() or p.stat().st_size == 0:
            fail(f"Отсутствует или пуста обязательная иконка: web/{fname}")
            continue
        dims = read_png_dimensions(p)
        if dims != expected_size:
            fail(f"web/{fname} имеет размер {dims}, ожидалось {expected_size}")

    ok("Manifest и иконки (192x192, 512x512, apple-touch-icon 180x180) валидны")


def parse_precache_assets(sw_text: str) -> list[str]:
    match = re.search(r"const\s+PRECACHE_ASSETS\s*=\s*\[(.*?)\];", sw_text, re.DOTALL)
    if not match:
        fail("В web/sw.js не найден массив PRECACHE_ASSETS")
        return []
    return re.findall(r"['\"]([^'\"]+)['\"]", match.group(1))


def check_sw_and_versions() -> list[str]:
    sw_path = WEB_DIR / "sw.js"
    if not sw_path.is_file():
        fail("web/sw.js отсутствует")
        return []

    sw_text = read_text(sw_path)
    assets = parse_precache_assets(sw_text)
    if not assets:
        return []

    # 1. Каждый путь в PRECACHE_ASSETS реально существует
    asset_set = set(assets)
    for entry in assets:
        if entry == "./":
            continue
        if not entry.startswith("./"):
            fail(f"Путь в PRECACHE_ASSETS не относительный: {entry!r}")
            continue
        target = (WEB_DIR / entry[2:]).resolve()
        if not target.is_file() or target.stat().st_size == 0:
            fail(f"Файл из PRECACHE_ASSETS отсутствует или пуст: {entry}")

    # 2. Все ассеты приложения в web/ включены в PRECACHE_ASSETS
    tracked_exts = {".html", ".css", ".js", ".webmanifest", ".png", ".svg", ".wasm"}
    for path in sorted(WEB_DIR.rglob("*")):
        if not path.is_file():
            continue
        rel = "./" + path.relative_to(WEB_DIR).as_posix()
        if rel == "./sw.js":
            continue
        if path.suffix.lower() in tracked_exts and rel not in asset_set:
            fail(f"Файл {rel} отсутствует в PRECACHE_ASSETS (web/sw.js)")

    # 3. Обязательные механики SW
    for pattern, label in [
        (r"url\.origin\s*!==\s*self\.location\.origin", "bypass сторонних origin"),
        (r"mode\s*===\s*['\"]navigate['\"]", "ветка navigate -> ./index.html"),
        (r"AbortController", "таймаут Network-First"),
        (r"cache:\s*['\"]no-cache['\"]", "обход HTTP-кэша (cache: no-cache)"),
    ]:
        if not re.search(pattern, sw_text):
            fail(f"В web/sw.js отсутствует: {label}")

    # 4. Согласованность версий (sw.js CACHE_NAME, ui-settings.js APP_VERSION, index.html ?v=)
    sw_ver_m = re.search(r"CACHE_NAME\s*=\s*['\"][^'\"]*-v(\d+\.\d+\.\d+)['\"]", sw_text)
    settings_text = read_text(WEB_DIR / "js" / "ui-settings.js")
    app_ver_m = re.search(r"APP_VERSION\s*=\s*['\"]v(\d+\.\d+\.\d+)['\"]", settings_text)
    html_text = read_text(WEB_DIR / "index.html")
    html_vs = set(re.findall(r"\?v=(\d+)", html_text))

    if not sw_ver_m or not app_ver_m:
        fail("Не удалось извлечь версию из sw.js (CACHE_NAME) или ui-settings.js (APP_VERSION)")
    else:
        sw_ver = sw_ver_m.group(1)
        app_ver = app_ver_m.group(1)
        expected_v = sw_ver.replace(".", "")
        if sw_ver != app_ver:
            fail(f"Несовпадение версий: sw.js=v{sw_ver}, ui-settings.js=v{app_ver}")
        if html_vs != {expected_v}:
            fail(f"Несовпадение ?v= в index.html ({sorted(html_vs)}), ожидалось [{expected_v}] для v{sw_ver}")

    ok(f"SW Precache ({len(assets)} записей), стратегии кэширования и версии синхронизированы")
    return assets


def strip_js_comments(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
    text = re.sub(r"(?m)(?<!:)//.*$", "", text)
    return text


def check_html_and_security() -> None:
    html_path = WEB_DIR / "index.html"
    html_text = read_text(html_path)

    if re.search(r"<script[^>]+telegram\.org", html_text, re.IGNORECASE):
        fail("В web/index.html найден синхронный <script> telegram.org (должна быть ленивая загрузка в telegram.js)")

    if "./manifest.webmanifest" not in html_text:
        fail("В web/index.html не подключён ./manifest.webmanifest")

    if "./apple-touch-icon.png" not in html_text:
        fail("В web/index.html не подключён ./apple-touch-icon.png")

    # Проверка утечек секретов / URL GAS / query-токенов в web/ и gas/Code.gs
    scan_files = [p for p in WEB_DIR.rglob("*") if p.is_file() and p.suffix.lower() in {".html", ".css", ".js", ".webmanifest"}]
    if GAS_FILE.is_file():
        scan_files.append(GAS_FILE)

    gas_url_re = re.compile(r"https://script\.google\.com/macros/s/[A-Za-z0-9_-]{20,}/exec")
    query_token_re = re.compile(r"[?&]token=")
    hardcoded_secret_re = re.compile(r"SECRET_TOKEN\s*=\s*['\"][^'\"]+['\"]|CHANGE_ME")

    for path in scan_files:
        text = read_text(path)
        rel = path.relative_to(ROOT_DIR).as_posix()
        if gas_url_re.search(text):
            fail(f"Найден захардкоженный GAS Web App URL в {rel}")
        if query_token_re.search(text):
            fail(f"Найдена небезопасная передача токена через query string в {rel}")
        if hardcoded_secret_re.search(text):
            fail(f"Найден захардкоженный секрет/заглушка токена в {rel}")

    # Запрет прямого confirm() в UI-модулях (кроме фолбека в telegram.js)
    bare_confirm_re = re.compile(r"(?<![.\w])confirm\s*\(")
    for js_file in sorted((WEB_DIR / "js").glob("*.js")):
        if js_file.name == "telegram.js":
            continue
        code = strip_js_comments(read_text(js_file))
        if bare_confirm_re.search(code):
            fail(f"Найден прямой вызов confirm() в web/js/{js_file.name} (используйте telegramConfirm)")

    # Чистота api.js: без localStorage и DOM
    api_code = strip_js_comments(read_text(WEB_DIR / "js" / "api.js"))
    if re.search(r"\b(localStorage|sessionStorage|document)\b", api_code):
        fail("web/js/api.js не должен обращаться к localStorage/sessionStorage/document")

    ok("HTML, ленивый Telegram SDK и security-lint пройдены")


def check_esm_imports_and_dom_ids() -> None:
    html_text = read_text(WEB_DIR / "index.html")
    html_ids = set(re.findall(r'\bid=["\']([^"\']+)["\']', html_text))

    static_import_re = re.compile(r"""(?:import|export)\s+[^'"]*?\bfrom\s+['"](\.[^'"]+)['"]""")
    named_import_re = re.compile(r"""import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]""", re.DOTALL)
    dynamic_import_re = re.compile(r"""import\(\s*['"](\.[^'"]+)['"]\s*\)""")
    get_by_id_re = re.compile(r"""document\.getElementById\(\s*['"]([^'"]+)['"]\s*\)""")

    js_files = sorted((WEB_DIR / "js").glob("*.js"))
    exports_by_file: dict[Path, set[str]] = {}
    for js_file in js_files:
        code = strip_js_comments(read_text(js_file))
        names: set[str] = set()
        names.update(re.findall(r"\bexport\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)", code))
        for block in re.findall(r"\bexport\s*\{([^}]+)\}", code, re.DOTALL):
            for part in block.split(","):
                part = part.strip()
                if not part:
                    continue
                alias = part.split(" as ")[-1].strip()
                if alias:
                    names.add(alias)
        exports_by_file[js_file.resolve()] = names

    import_count = 0
    named_count = 0
    id_count = 0

    for js_file in js_files:
        text = read_text(js_file)
        code = strip_js_comments(text)
        for spec in static_import_re.findall(code) + dynamic_import_re.findall(code):
            clean_spec = spec.split("?", 1)[0].split("#", 1)[0]
            target = (js_file.parent / clean_spec).resolve()
            import_count += 1
            if not target.is_file():
                fail(f"Неразрешимый ESM-импорт {spec!r} в web/js/{js_file.name}")

        for block, spec in named_import_re.findall(code):
            clean_spec = spec.split("?", 1)[0].split("#", 1)[0]
            target = (js_file.parent / clean_spec).resolve()
            target_exports = exports_by_file.get(target, set())
            for part in block.split(","):
                part = part.strip()
                if not part:
                    continue
                orig_name = part.split(" as ")[0].strip()
                named_count += 1
                if target.is_file() and orig_name not in target_exports:
                    fail(f"Символ {orig_name!r}, импортируемый в web/js/{js_file.name} из {spec}, не экспортируется")

        for dom_id in get_by_id_re.findall(code):
            id_count += 1
            if dom_id not in html_ids:
                fail(f"DOM ID {dom_id!r} из web/js/{js_file.name} отсутствует в web/index.html")

    ok(f"ESM-импорты ({import_count} файлов, {named_count} символов) и статические DOM ID ({id_count}) проверены")


def check_gas_contract() -> None:
    if not GAS_FILE.is_file():
        fail("gas/Code.gs отсутствует")
        return

    text = read_text(GAS_FILE)
    required_symbols = [
        "validateTelegramInitData",
        "constantTimeEquals",
        "LockService.getScriptLock()",
        "tryLock",
        "DATA_REV",
        "syncBatch",
        "handleSyncBatch",
        "setNumberFormat",
        "initApiToken",
        "rotateApiToken",
        "checkTelegramConfig",
        "SERVER_BUSY",
        "TG_USER_NOT_ALLOWED",
    ]
    for sym in required_symbols:
        if sym not in text:
            fail(f"В gas/Code.gs отсутствует обязательный символ: {sym}")

    if "waitLock(" in text:
        fail("В gas/Code.gs используется waitLock() вместо tryLock()")

    if "URLSearchParams" in text:
        fail("В gas/Code.gs используется браузерный URLSearchParams (недоступен в GAS)")

    # Проверяем, что handleSyncBatch изолирует ошибки через try/catch
    batch_m = re.search(r"function\s+handleSyncBatch\s*\([^)]*\)\s*\{(.*?)\n\}", text, re.DOTALL)
    if not batch_m:
        fail("Не удалось найти тело функции handleSyncBatch в gas/Code.gs")
    else:
        body = batch_m.group(1)
        if "try" not in body or "catch" not in body:
            fail("handleSyncBatch должен оборачивать каждую операцию в try/catch")
        if "SpreadsheetApp.flush()" not in body or "bumpRev()" not in body:
            fail("handleSyncBatch должен вызывать SpreadsheetApp.flush() и bumpRev() один раз по итогам батча")

    ok("Контракт gas/Code.gs проверен")


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


def check_http_smoke(precache_assets: list[str]) -> None:
    if not precache_assets:
        fail("Пропущен HTTP smoke-test: пустой PRECACHE_ASSETS")
        return

    handler = functools.partial(QuietHandler, directory=str(WEB_DIR))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    urls_to_check = list(precache_assets) + ["./index.html?api=https://script.google.com/macros/s/test/exec"]

    checked = 0
    try:
        for rel in urls_to_check:
            path_part = rel[1:] if rel.startswith("./") else "/" + rel.lstrip("/")
            full_url = f"http://127.0.0.1:{port}{path_part}"
            try:
                with opener.open(full_url, timeout=5) as resp:
                    status = resp.getcode()
                    body = resp.read()
            except urllib.error.URLError as exc:
                fail(f"HTTP smoke-test не смог загрузить {rel}: {exc}")
                continue

            if status != 200:
                fail(f"HTTP {status} для {rel}")
                continue
            if not body:
                fail(f"Пустое тело ответа для {rel}")
                continue
            if rel.endswith(".png") and not body.startswith(b"\x89PNG\r\n\x1a\n"):
                fail(f"Некорректная PNG-сигнатура для {rel}")
            if rel.endswith(".wasm") and not body.startswith(b"\x00asm"):
                fail(f"Некорректная WASM-сигнатура для {rel}")
            checked += 1
    finally:
        server.shutdown()
        server.server_close()

    ok(f"Локальный HTTP smoke-test пройден ({checked} URL, HTTP 200)")


def main() -> int:
    os.chdir(ROOT_DIR)
    check_manifest_and_icons()
    assets = check_sw_and_versions()
    check_html_and_security()
    check_esm_imports_and_dom_ids()
    check_gas_contract()
    check_http_smoke(assets)

    print(f"\nИтого: {len(passed)} проверок пройдено, {len(errors)} ошибок.")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())

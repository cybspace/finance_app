/**
 * Ленивая интеграция с Telegram Mini App (WebApp SDK).
 * В обычном браузере / PWA SDK не загружается (0 внешних запросов), а все методы работают как безопасные no-op / фолбеки.
 */

const TG_SDK_URL = 'https://telegram.org/js/telegram-web-app.js';
const TG_SDK_TIMEOUT_MS = 3500;

let initPromise = null;
let backButtonHandler = null;

function getWebApp() {
  if (typeof window === 'undefined') return null;
  return window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
}

/**
 * Локальная (без сети) проверка признаков окружения Telegram WebView.
 */
export function detectTelegramEnvironment() {
  if (typeof window === 'undefined') return false;
  const tg = getWebApp();
  if (tg && typeof tg.initData === 'string' && tg.initData.length > 0) return true;
  if (tg && typeof tg.platform === 'string' && tg.platform && tg.platform !== 'unknown') return true;
  if (window.TelegramWebviewProxy || window.TelegramWebview) return true;
  if (/(^|[#&])tgWebApp(Version|Platform|Data)=/.test(window.location.hash || '')) return true;
  return false;
}

function loadTelegramScript(timeoutMs = TG_SDK_TIMEOUT_MS) {
  if (getWebApp()) return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector(`script[src="${TG_SDK_URL}"]`);
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };

    const timer = setTimeout(() => finish(Boolean(getWebApp())), timeoutMs);

    if (existing) {
      existing.addEventListener('load', () => finish(Boolean(getWebApp())), { once: true });
      existing.addEventListener('error', () => finish(false), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = TG_SDK_URL;
    script.async = true;
    script.onload = () => finish(Boolean(getWebApp()));
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  });
}

/**
 * UI-режим: true внутри Telegram WebView (даже если initData пустой, например в превью).
 */
export function isTelegramWebView() {
  const tg = getWebApp();
  if (!tg) return false;
  if (typeof tg.initData === 'string' && tg.initData.length > 0) return true;
  if (typeof tg.platform === 'string' && tg.platform && tg.platform !== 'unknown') return true;
  return false;
}

/**
 * Auth-режим: true ТОЛЬКО если есть непустая подписанная строка tg.initData.
 */
export function isTelegramMiniApp() {
  const tg = getWebApp();
  return Boolean(tg && typeof tg.initData === 'string' && tg.initData.length > 0);
}

export function getTelegramInitData() {
  const tg = getWebApp();
  return tg && typeof tg.initData === 'string' ? tg.initData : '';
}

export function getTelegramUser() {
  const tg = getWebApp();
  return (tg && tg.initDataUnsafe && tg.initDataUnsafe.user) || null;
}

function applyTelegramTheme(tg) {
  const root = document.documentElement;
  const isDark = tg.colorScheme === 'dark';
  root.classList.toggle('theme-dark', isDark);
  root.classList.toggle('theme-light', !isDark);

  const headerColor = isDark ? '#0b1120' : '#0f172a';
  const bgColor = isDark ? '#0b1120' : '#f1f5f9';

  try {
    if (typeof tg.setHeaderColor === 'function') tg.setHeaderColor(headerColor);
    if (typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor(bgColor);
  } catch {
    // Старые клиенты Telegram могут не поддерживать методы цвета
  }
}

function applyTelegramSafeArea(tg) {
  const root = document.documentElement;
  const sa = tg.safeAreaInset || {};
  const csa = tg.contentSafeAreaInset || {};
  const top = (Number(sa.top) || 0) + (Number(csa.top) || 0);
  const bottom = (Number(sa.bottom) || 0) + (Number(csa.bottom) || 0);
  root.style.setProperty('--tg-safe-top', `${top}px`);
  root.style.setProperty('--tg-safe-bottom', `${bottom}px`);

  if (typeof tg.viewportStableHeight === 'number' && tg.viewportStableHeight > 0) {
    root.style.setProperty('--tg-viewport-stable-height', `${tg.viewportStableHeight}px`);
  }
}

export function initTelegramApp() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (!detectTelegramEnvironment()) return false;

    await loadTelegramScript(TG_SDK_TIMEOUT_MS);
    const tg = getWebApp();
    if (!tg || !isTelegramWebView()) return false;

    document.documentElement.classList.add('is-tma');

    try {
      if (typeof tg.ready === 'function') tg.ready();
      if (typeof tg.expand === 'function') tg.expand();
      if (typeof tg.disableVerticalSwipes === 'function') tg.disableVerticalSwipes();
    } catch {
      // ignore
    }

    applyTelegramTheme(tg);
    applyTelegramSafeArea(tg);

    try {
      if (typeof tg.onEvent === 'function') {
        tg.onEvent('themeChanged', () => applyTelegramTheme(tg));
        tg.onEvent('safeAreaChanged', () => applyTelegramSafeArea(tg));
        tg.onEvent('contentSafeAreaChanged', () => applyTelegramSafeArea(tg));
        tg.onEvent('viewportChanged', () => applyTelegramSafeArea(tg));
      }
    } catch {
      // ignore
    }

    return true;
  })();

  return initPromise;
}

/**
 * Привязывает нативную кнопку «Назад» в шапке Telegram (например, для закрытия модального окна).
 */
export function setTelegramBackButton(onClick) {
  const tg = getWebApp();
  if (!isTelegramWebView() || !tg || !tg.BackButton) return;

  try {
    if (backButtonHandler) {
      tg.BackButton.offClick(backButtonHandler);
      backButtonHandler = null;
    }
    if (typeof onClick === 'function') {
      backButtonHandler = onClick;
      tg.BackButton.onClick(backButtonHandler);
      tg.BackButton.show();
    } else {
      tg.BackButton.hide();
    }
  } catch {
    // ignore
  }
}

/**
 * Подтверждение действия через нативный диалог Telegram (с фолбеком на window.confirm).
 */
export function telegramConfirm(message) {
  const text = String(message || '');
  const tg = getWebApp();
  if (isTelegramWebView() && tg && typeof tg.showConfirm === 'function') {
    return new Promise((resolve) => {
      try {
        tg.showConfirm(text, (confirmed) => resolve(Boolean(confirmed)));
      } catch {
        resolve(window.confirm(text));
      }
    });
  }
  return Promise.resolve(window.confirm(text));
}

/**
 * Тактильный отклик в Telegram Mini App ('light' | 'medium' | 'heavy' | 'selection' | 'success' | 'warning' | 'error').
 */
export function haptic(kind = 'light') {
  const tg = getWebApp();
  if (!isTelegramWebView() || !tg || !tg.HapticFeedback) return;

  try {
    if (kind === 'selection') {
      tg.HapticFeedback.selectionChanged();
    } else if (kind === 'success' || kind === 'error' || kind === 'warning') {
      tg.HapticFeedback.notificationOccurred(kind);
    } else {
      tg.HapticFeedback.impactOccurred(kind);
    }
  } catch {
    // ignore
  }
}

export const telegram = {
  init: initTelegramApp,
  isActive: isTelegramWebView,
  hasAuth: isTelegramMiniApp,
  getInitData: getTelegramInitData,
  getUser: getTelegramUser,
  setBackButton: setTelegramBackButton,
  confirm: telegramConfirm,
  haptic,
};

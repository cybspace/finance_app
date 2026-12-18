/**
 * Интеграция с Telegram Mini App (WebApp SDK).
 * В обычном браузере / PWA все вызовы безопасно работают как no-op.
 */

let backButtonHandler = null;

function getWebApp() {
  if (typeof window === 'undefined') return null;
  return window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
}

/**
 * Возвращает true, только если приложение реально запущено внутри Telegram Mini App
 * (есть подписанная строка initData).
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

export function initTelegramApp() {
  if (!isTelegramMiniApp()) return false;

  const tg = getWebApp();
  document.documentElement.classList.add('is-tma');

  try {
    tg.ready();
    tg.expand();
  } catch {
    // ignore
  }

  applyTelegramTheme(tg);
  try {
    tg.onEvent('themeChanged', () => applyTelegramTheme(tg));
  } catch {
    // ignore
  }

  return true;
}

/**
 * Привязывает нативную кнопку «Назад» в шапке Telegram (например, для закрытия модального окна).
 */
export function setTelegramBackButton(onClick) {
  const tg = getWebApp();
  if (!isTelegramMiniApp() || !tg || !tg.BackButton) return;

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
 * Тактильный отклик в Telegram Mini App ('light' | 'medium' | 'success' | 'error').
 */
export function haptic(kind = 'light') {
  const tg = getWebApp();
  if (!isTelegramMiniApp() || !tg || !tg.HapticFeedback) return;

  try {
    if (kind === 'success' || kind === 'error' || kind === 'warning') {
      tg.HapticFeedback.notificationOccurred(kind);
    } else {
      tg.HapticFeedback.impactOccurred(kind);
    }
  } catch {
    // ignore
  }
}

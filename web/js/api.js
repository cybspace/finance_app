/**
 * HTTP-клиент для Google Apps Script Web App.
 * Использует POST с Content-Type: text/plain;charset=utf-8 (Simple Request без CORS preflight).
 * Не зависит от localStorage и DOM.
 */

const REQUEST_TIMEOUT_MS = 20000;

export const RETRYABLE_ERROR_CODES = new Set([
  'NETWORK_ERROR',
  'TIMEOUT',
  'HTTP_5XX',
  'SERVER_BUSY',
]);

export const AUTH_ERROR_CODES = new Set([
  'UNAUTHORIZED',
  'TG_AUTH_EXPIRED',
  'TG_INVALID_SIGNATURE',
  'TG_NOT_CONFIGURED',
  'TG_USER_NOT_ALLOWED',
  'TG_INVALID_USER',
  'SERVER_TOKEN_NOT_CONFIGURED',
  'HTML_RESPONSE',
  'NOT_CONFIGURED',
]);

export function isRetryableErrorCode(code) {
  return RETRYABLE_ERROR_CODES.has(String(code || ''));
}

export function isAuthErrorCode(code) {
  const s = String(code || '');
  return AUTH_ERROR_CODES.has(s) || s.startsWith('TG_USER_NOT_ALLOWED:');
}

export class ApiError extends Error {
  constructor(message, code = 'API_ERROR', { retryable = false, details = null, status = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.retryable = Boolean(retryable);
    this.details = details;
    this.status = status;
  }
}

function mapServerError(rawCode, details = null) {
  const code = String(rawCode || 'SERVER_ERROR');

  if (code === 'UNAUTHORIZED') {
    return new ApiError('Неверный API Token', 'UNAUTHORIZED', { retryable: false, details });
  }
  if (code === 'SERVER_TOKEN_NOT_CONFIGURED') {
    return new ApiError(
      'На сервере не создан API_TOKEN — запустите initApiToken() в Apps Script',
      'SERVER_TOKEN_NOT_CONFIGURED',
      { retryable: false, details }
    );
  }
  if (code === 'TG_NOT_CONFIGURED') {
    return new ApiError(
      'В Apps Script не задан TG_BOT_TOKEN (Настройки проекта → Свойства скрипта)',
      'TG_NOT_CONFIGURED',
      { retryable: false, details }
    );
  }
  if (code === 'TG_AUTH_EXPIRED') {
    return new ApiError(
      'Сессия Telegram устарела — закройте и откройте Mini App заново',
      'TG_AUTH_EXPIRED',
      { retryable: false, details }
    );
  }
  if (code === 'TG_INVALID_SIGNATURE') {
    return new ApiError(
      'Неверная подпись Telegram. Проверьте TG_BOT_TOKEN в Apps Script.',
      'TG_INVALID_SIGNATURE',
      { retryable: false, details }
    );
  }
  if (code === 'TG_INVALID_USER') {
    return new ApiError(
      'Не удалось определить пользователя Telegram — переоткройте Mini App',
      'TG_INVALID_USER',
      { retryable: false, details }
    );
  }
  if (code === 'TG_USER_NOT_ALLOWED' || code.startsWith('TG_USER_NOT_ALLOWED:')) {
    const uid = (details && details.userId) || (code.includes(':') ? code.split(':')[1] : '');
    return new ApiError(
      `Доступ закрыт. Добавьте ваш Telegram ID (${uid || 'неизвестен'}) в TG_ALLOWED_USER_IDS в Apps Script.`,
      'TG_USER_NOT_ALLOWED',
      { retryable: false, details: uid ? { userId: String(uid) } : details }
    );
  }
  if (code === 'SERVER_BUSY') {
    return new ApiError(
      'Таблица занята другим запросом, повторите через секунду',
      'SERVER_BUSY',
      { retryable: true, details }
    );
  }
  if (code === 'VALIDATION_ERROR' || code.startsWith('VALIDATION_ERROR:')) {
    return new ApiError(`Ошибка проверки данных: ${code}`, 'VALIDATION_ERROR', { retryable: false, details });
  }
  if (code === 'UNKNOWN_ACTION' || code.startsWith('UNKNOWN_ACTION:')) {
    return new ApiError(`Неизвестное действие сервера: ${code}`, 'UNKNOWN_ACTION', { retryable: false, details });
  }
  return new ApiError(`Ошибка сервера: ${code}`, code, { retryable: false, details });
}

export async function callGasApi({
  url,
  token = '',
  tgInitData = '',
  action,
  data = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
}) {
  if (!url || (!token && !tgInitData)) {
    throw new ApiError('Не настроены параметры подключения к серверу', 'NOT_CONFIGURED', { retryable: false });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const requestBody = tgInitData
    ? { tgInitData, action, data }
    : { token, action, data };

  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    if (!res.ok) {
      if (res.status >= 500) {
        throw new ApiError(
          `Временная ошибка сервера (HTTP ${res.status})`,
          'HTTP_5XX',
          { retryable: true, status: res.status }
        );
      }
      throw new ApiError(
        `Ошибка запроса к серверу (HTTP ${res.status})`,
        'HTTP_4XX',
        { retryable: false, status: res.status }
      );
    }

    const rawText = await res.text();

    // Apps Script при проблемах деплоя/доступа отдаёт HTML-страницу со статусом 200
    const trimmed = rawText.trim();
    if (!trimmed || trimmed.startsWith('<')) {
      throw new ApiError(
        'Сервер вернул HTML вместо JSON. Проверьте права деплоя Apps Script (Доступ: «Все» / Anyone).',
        'HTML_RESPONSE',
        { retryable: false }
      );
    }

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new ApiError('Некорректный JSON от сервера', 'BAD_JSON', { retryable: false });
    }

    if (!parsed || parsed.ok !== true) {
      throw mapServerError(parsed && parsed.error, parsed && parsed.details);
    }

    return parsed.data;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err && err.name === 'AbortError') {
      throw new ApiError('Таймаут ответа от Google Apps Script', 'TIMEOUT', { retryable: true });
    }
    throw new ApiError('Нет связи с сервером', 'NETWORK_ERROR', { retryable: true });
  } finally {
    clearTimeout(timer);
  }
}

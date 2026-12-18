/**
 * HTTP-клиент для Google Apps Script Web App.
 * Использует POST с Content-Type: text/plain;charset=utf-8 (Simple Request без CORS preflight).
 */

const REQUEST_TIMEOUT_MS = 20000;

export class ApiError extends Error {
  constructor(message, code = 'API_ERROR') {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

export async function callGasApi({ url, token, action, data = {} }) {
  if (!url || !token) {
    throw new ApiError('Не настроены URL и токен сервера', 'NOT_CONFIGURED');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({ token, action, data }),
      signal: controller.signal,
    });

    const rawText = await res.text();

    // Apps Script при проблемах деплоя/доступа отдаёт HTML-страницу со статусом 200
    const trimmed = rawText.trim();
    if (!trimmed || trimmed.startsWith('<')) {
      throw new ApiError(
        'Сервер вернул HTML вместо JSON. Проверьте права деплоя Apps Script (Доступ: «Все» / Anyone).',
        'HTML_RESPONSE'
      );
    }

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new ApiError('Некорректный JSON от сервера', 'BAD_JSON');
    }

    if (!parsed.ok) {
      const code = parsed.error || 'SERVER_ERROR';
      if (code === 'UNAUTHORIZED') {
        throw new ApiError('Неверный API Token', 'UNAUTHORIZED');
      }
      if (code === 'SERVER_BUSY') {
        throw new ApiError('Таблица занята другим запросом, повторите через секунду', 'SERVER_BUSY');
      }
      throw new ApiError(`Ошибка сервера: ${code}`, code);
    }

    return parsed.data;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err && err.name === 'AbortError') {
      throw new ApiError('Таймаут ответа от Google Apps Script', 'TIMEOUT');
    }
    throw new ApiError('Нет связи с сервером', 'NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
  }
}

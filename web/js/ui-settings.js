/**
 * Вкладка «Шаблон»: управление шаблоном регулярок + подключение Google Sheets + ссылка для 2-го телефона.
 */

import {
  escapeHtml,
  formatMoney,
  formatMoneyInput,
  parseMoneyInput,
  sumBy,
} from './calc.js';
import { openModal, showToast } from './modal.js';
import { store } from './store.js';
import { getTelegramUser, isTelegramMiniApp, telegramConfirm } from './telegram.js';

function renderTemplateGroup(templates, period, title) {
  const list = templates.filter((t) => t.period === period);
  const activeTotal = sumBy(list.filter((t) => t.is_active), (t) => t.default_amount);

  const rowsHtml = list.length
    ? list
        .map(
          (t) => `
        <div class="item-row ${!t.is_active ? 'is-paid' : ''}">
          <button type="button" class="item-main" data-edit-tpl="${escapeHtml(t.id)}">
            <div class="item-title">${escapeHtml(t.title)}</div>
            <div class="item-meta">
              <span>${t.day}-го числа</span>
              ${!t.is_active ? `<span>· выкл.</span>` : ''}
            </div>
          </button>
          <button type="button" class="item-amount num" data-edit-tpl="${escapeHtml(t.id)}">
            ${formatMoney(t.default_amount)}
          </button>
        </div>`
        )
        .join('')
    : `<div class="empty-state">Нет шаблонов в этом периоде</div>`;

  return `
    <div class="divider-label">
      <span>${escapeHtml(title)}</span>
      <span class="num">${formatMoney(activeTotal)}</span>
    </div>
    <div class="item-list">${rowsHtml}</div>
  `;
}

const DRAFT_KEY = 'fin_v2_cfg_draft';
export const APP_VERSION = 'v2.3.0';

export function readConfigDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveConfigDraft(url, token) {
  try {
    if (!url && !token) {
      localStorage.removeItem(DRAFT_KEY);
    } else {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ url, token }));
    }
  } catch {
    // ignore
  }
}

function clearConfigDraft() {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    // ignore
  }
}

export function renderSettingsTab(container, state) {
  const cfg = store.config;
  const draft = readConfigDraft();
  const urlVal = draft ? draft.url : cfg.url;
  const tokenVal = draft ? draft.token : cfg.token;
  const inTma = isTelegramMiniApp();
  const tgUser = getTelegramUser();

  const tgBannerHtml = inTma
    ? `<div class="settings-pad" style="padding-bottom:0;">
        <div class="banner info">
          <span>Telegram Mini App${tgUser ? ` · ${escapeHtml(tgUser.first_name || '')} (ID: <strong>${escapeHtml(String(tgUser.id))}</strong>)` : ''} — вход по подписи Telegram</span>
        </div>
      </div>`
    : '';

  container.innerHTML = `
    <section class="card">
      <div class="section-header">
        <div class="section-title">Шаблон регулярок</div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-add-tpl">+ Добавить</button>
      </div>
      ${renderTemplateGroup(state.templates, '5-20', 'Период 5–20 (ЗП 5-го)')}
      ${renderTemplateGroup(state.templates, '20-5', 'Период 20–5 (ЗП 20-го)')}
      <div class="settings-pad">
        <p class="helper-text">Правки в шаблоне применяются ко всем новым месяцам и не меняют уже созданные.</p>
      </div>
    </section>

    <section class="card">
      <div class="section-header">
        <div class="section-title">Подключение к Google Sheets</div>
      </div>
      ${tgBannerHtml}
      <form id="config-form" class="settings-pad">
        <div class="form-group">
          <label class="form-label" for="cfg-url">Apps Script Web App URL</label>
          <input id="cfg-url" class="input" type="url" value="${escapeHtml(urlVal)}" placeholder="https://script.google.com/macros/s/.../exec">
        </div>
        ${
          inTma
            ? `<p class="helper-text" style="margin-bottom:12px;">В Telegram API Token не требуется — сервер проверяет криптоподпись Telegram и ваш ID (${tgUser ? escapeHtml(String(tgUser.id)) : '—'}).</p>`
            : `<div class="form-group">
                <label class="form-label" for="cfg-token">API Token</label>
                <input id="cfg-token" class="input" type="password" value="${escapeHtml(tokenVal)}" placeholder="Секретный токен из initApiToken()">
              </div>`
        }
        <div class="modal-actions" style="margin-top:8px;">
          <button type="submit" class="btn btn-primary" id="btn-save-cfg">Проверить и сохранить</button>
        </div>
      </form>

      ${
        store.isConfigured()
          ? `<div class="settings-pad" style="border-top:1px solid var(--border);display:flex;flex-direction:column;gap:8px;">
              ${
                cfg.token
                  ? `<button type="button" class="btn btn-secondary btn-block" id="btn-copy-invite">
                      Скопировать ссылку для второго телефона (PWA)
                    </button>`
                  : ''
              }
              <button type="button" class="btn btn-secondary btn-block" id="btn-copy-tma-url">
                Скопировать URL для Telegram (@BotFather)
              </button>
              <p class="helper-text">URL для @BotFather содержит только адрес Apps Script (без токена) — авторизация в Telegram идёт автоматически по подписи.</p>
            </div>`
          : ''
      }

      <div class="settings-pad" style="border-top:1px solid var(--border);display:flex;flex-direction:column;gap:8px;">
        <button type="button" class="btn btn-secondary btn-block" id="btn-toggle-demo">
          ${store.isDemo() ? 'Выключить демо-режим' : 'Включить локальный демо-режим'}
        </button>
        ${
          store.isDemo()
            ? `<button type="button" class="btn btn-danger btn-sm btn-block" id="btn-reset-demo">Сбросить демо-данные</button>`
            : ''
        }
        <p class="helper-text" style="text-align:center;">Версия приложения: ${APP_VERSION}</p>
      </div>
    </section>
  `;

  container.querySelector('#btn-add-tpl')?.addEventListener('click', () => openTemplateModal());

  container.querySelectorAll('[data-edit-tpl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = state.templates.find((t) => t.id === btn.dataset.editTpl);
      if (tpl) openTemplateModal(tpl);
    });
  });

  const urlInput = container.querySelector('#cfg-url');
  const tokenInput = container.querySelector('#cfg-token');
  const onDraftInput = () => saveConfigDraft(urlInput ? urlInput.value : '', tokenInput ? tokenInput.value : cfg.token);
  ['input', 'change', 'blur'].forEach((evt) => {
    urlInput?.addEventListener(evt, onDraftInput);
    tokenInput?.addEventListener(evt, onDraftInput);
  });

  container.querySelector('#config-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = (urlInput ? urlInput.value : '').trim();
    const token = (tokenInput ? tokenInput.value : cfg.token).trim();
    const btn = container.querySelector('#btn-save-cfg');

    if (!url || (!inTma && !token)) {
      return showToast(inTma ? 'Укажите Apps Script Web App URL' : 'Укажите и URL, и API Token', 'error');
    }

    btn.disabled = true;
    btn.textContent = 'Проверяем...';
    try {
      await store.testConnection(url, inTma ? '' : token);
      clearConfigDraft();
      store.saveConfig({ url, token, demoMode: false });
      showToast('Подключение успешно!', 'success');
      await store.refresh({ force: true });
    } catch (err) {
      showToast(err.message || 'Не удалось подключиться', 'error', 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Проверить и сохранить';
    }
  });

  container.querySelector('#btn-copy-invite')?.addEventListener('click', async () => {
    const link = store.buildInviteUrl();
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      showToast('Ссылка скопирована в буфер', 'success');
    } catch {
      prompt('Скопируйте ссылку для второго телефона:', link);
    }
  });

  container.querySelector('#btn-copy-tma-url')?.addEventListener('click', async () => {
    const link = store.buildTelegramMiniAppUrl();
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      showToast('URL для @BotFather скопирован', 'success');
    } catch {
      prompt('Скопируйте URL для @BotFather:', link);
    }
  });

  container.querySelector('#btn-toggle-demo')?.addEventListener('click', () => {
    const nextDemo = !store.isDemo();
    store.saveConfig({ url: store.config.url, token: store.config.token, demoMode: nextDemo });
    showToast(nextDemo ? 'Демо-режим включён' : 'Демо-режим выключен');
    if (!nextDemo && store.isConfigured()) {
      store.refresh({ force: true });
    }
  });

  container.querySelector('#btn-reset-demo')?.addEventListener('click', async () => {
    if (await telegramConfirm('Сбросить все изменения в демо-режиме?')) {
      store.resetDemo();
      showToast('Демо-данные сброшены');
    }
  });
}

export function openTemplateModal(existing = null) {
  const isNew = !existing;
  const item = existing || {
    period: '5-20',
    day: 10,
    title: '',
    default_amount: 0,
    is_active: true,
  };

  openModal({
    title: isNew ? 'Новая регулярка в шаблоне' : 'Редактировать шаблон',
    bodyHtml: `
      <form id="tpl-form">
        <div class="form-group">
          <label class="form-label" for="tpl-title">Название</label>
          <input id="tpl-title" class="input" type="text" required value="${escapeHtml(item.title)}" placeholder="Например, Интернет">
        </div>
        <div class="form-group">
          <label class="form-label" for="tpl-amount">Базовая сумма, ₽</label>
          <input id="tpl-amount" class="input num" type="text" inputmode="decimal" value="${item.default_amount > 0 ? escapeHtml(formatMoneyInput(item.default_amount)) : ''}" placeholder="0">
        </div>
        <div class="form-group">
          <label class="form-label">Период</label>
          <div class="segmented" data-seg="period">
            <button type="button" class="seg-btn ${item.period === '5-20' ? 'active' : ''}" data-val="5-20">5–20 (ЗП 5-го)</button>
            <button type="button" class="seg-btn ${item.period === '20-5' ? 'active' : ''}" data-val="20-5">20–5 (ЗП 20-го)</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="tpl-day">Число месяца (ориентир)</label>
          <input id="tpl-day" class="input num" type="number" min="1" max="31" value="${item.day || 10}">
        </div>
        <div class="form-group">
          <label class="checkbox-row">
            <input type="checkbox" id="tpl-active" ${item.is_active ? 'checked' : ''}>
            <span>Включать при создании нового месяца</span>
          </label>
        </div>
        <div class="modal-actions">
          ${!isNew ? `<button type="button" class="btn btn-danger" id="tpl-delete">Удалить</button>` : ''}
          <button type="submit" class="btn btn-primary">Сохранить</button>
        </div>
      </form>
    `,
    onMount(sheet, close) {
      let period = item.period;
      sheet.querySelectorAll('[data-seg="period"] .seg-btn').forEach((b) => {
        b.addEventListener('click', () => {
          period = b.dataset.val;
          sheet.querySelectorAll('[data-seg="period"] .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
        });
      });

      if (isNew) setTimeout(() => sheet.querySelector('#tpl-title')?.focus(), 60);

      sheet.querySelector('#tpl-delete')?.addEventListener('click', async () => {
        if (await telegramConfirm(`Удалить «${item.title}» из шаблона?`)) {
          store.deleteTemplate(item.id);
          close();
          showToast('Удалено из шаблона');
        }
      });

      sheet.querySelector('#tpl-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const titleVal = sheet.querySelector('#tpl-title').value.trim();
        const amountVal = parseMoneyInput(sheet.querySelector('#tpl-amount').value, { allowEmpty: false });
        const dayVal = parseInt(sheet.querySelector('#tpl-day').value, 10) || 10;
        const isActive = sheet.querySelector('#tpl-active').checked;

        if (!titleVal) return showToast('Введите название', 'error');
        if (Number.isNaN(amountVal)) return showToast('Некорректная сумма', 'error');

        store.upsertTemplate({
          id: item.id,
          period,
          day: Math.min(31, Math.max(1, dayVal)),
          title: titleVal,
          default_amount: amountVal,
          sort_order: item.sort_order,
          is_active: isActive,
        });
        close();
      });
    },
  });
}

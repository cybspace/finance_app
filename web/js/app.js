/**
 * Точка входа PWA: роутинг вкладок, верхняя панель, FAB и Service Worker.
 */

import { escapeHtml, formatMonthLabel, shiftMonth } from './calc.js';
import { showToast } from './modal.js';
import { store } from './store.js';
import { initTelegramApp, isTelegramMiniApp } from './telegram.js';
import { openDebtModal, renderDebtsTab } from './ui-debts.js';
import { openExtraModal, renderMonthTab } from './ui-month.js';
import { openTemplateModal, readConfigDraft, renderSettingsTab } from './ui-settings.js';

const topbarEl = document.getElementById('topbar-content');
const mainEl = document.getElementById('main-content');
const fabEl = document.getElementById('fab-add');
const tabButtons = document.querySelectorAll('.tab-btn');

function renderSyncPill(state) {
  let dotClass = '';
  let label = 'Синхр.';

  if (state.syncStatus === 'demo') {
    dotClass = 'demo';
    label = 'Демо';
  } else if (state.syncStatus === 'syncing') {
    dotClass = 'syncing';
    label = 'Обновл...';
  } else if (state.syncStatus === 'auth_error') {
    dotClass = 'error';
    label = 'Нет доступа';
  } else if (state.pendingCount > 0) {
    dotClass = 'queued';
    label = `Очередь: ${state.pendingCount}`;
  } else if (state.syncStatus === 'offline') {
    dotClass = 'offline';
    label = 'Офлайн';
  } else if (state.syncStatus === 'error') {
    dotClass = 'error';
    label = 'Ошибка';
  } else if (state.syncStatus === 'unconfigured') {
    dotClass = 'offline';
    label = 'Не подкл.';
  } else {
    dotClass = '';
    label = 'В сети';
  }

  return `
    <button type="button" class="sync-pill" id="btn-sync-now" title="Нажмите для обновления">
      <span class="sync-dot ${dotClass}"></span>
      <span>${escapeHtml(label)}</span>
    </button>
  `;
}

function renderTopbar(state) {
  if (state.tab === 'month') {
    topbarEl.innerHTML = `
      <div class="month-nav">
        <button type="button" class="month-nav-btn" id="btn-prev-month" aria-label="Предыдущий месяц">‹</button>
        <div class="month-label">${escapeHtml(formatMonthLabel(state.month, { short: true }))}</div>
        <button type="button" class="month-nav-btn" id="btn-next-month" aria-label="Следующий месяц">›</button>
      </div>
      ${renderSyncPill(state)}
    `;
    topbarEl.querySelector('#btn-prev-month').addEventListener('click', () => {
      store.selectMonth(shiftMonth(state.month, -1));
    });
    topbarEl.querySelector('#btn-next-month').addEventListener('click', () => {
      store.selectMonth(shiftMonth(state.month, 1));
    });
  } else if (state.tab === 'debts') {
    topbarEl.innerHTML = `
      <div class="topbar-title">Долги и кредиты</div>
      ${renderSyncPill(state)}
    `;
  } else {
    topbarEl.innerHTML = `
      <div class="topbar-title">Шаблон и настройки</div>
      ${renderSyncPill(state)}
    `;
  }

  topbarEl.querySelector('#btn-sync-now')?.addEventListener('click', () => {
    if (!store.isConfigured() && !store.isDemo()) {
      store.setTab('settings');
      return;
    }
    store.flushQueue().then(() => store.refresh({ force: true }));
  });
}

let lastFailedOpsCount = store.state.failedOps.length;

function render(state) {
  if (state.failedOps && state.failedOps.length > lastFailedOpsCount) {
    const newest = state.failedOps[state.failedOps.length - 1];
    showToast(`Операция отклонена сервером: ${newest.error}`, 'error', 4500);
  }
  lastFailedOpsCount = state.failedOps ? state.failedOps.length : 0;

  tabButtons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.tab);
  });

  renderTopbar(state);

  const showFab =
    (store.isConfigured() || store.isDemo()) &&
    (state.tab === 'month' || state.tab === 'debts' || state.tab === 'settings');
  fabEl.classList.toggle('hidden', !showFab);

  if (state.tab === 'month') {
    renderMonthTab(mainEl, state);
  } else if (state.tab === 'debts') {
    renderDebtsTab(mainEl, state);
  } else {
    if (document.activeElement && document.activeElement.closest('#config-form')) {
      return;
    }
    renderSettingsTab(mainEl, state);
  }
}

// Навигация по нижним табам
tabButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    store.setTab(btn.dataset.tab);
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
});

// Контекстная кнопка +
fabEl.addEventListener('click', () => {
  if (store.state.tab === 'month') {
    openExtraModal();
  } else if (store.state.tab === 'debts') {
    openDebtModal();
  } else {
    openTemplateModal();
  }
});

// Регистрация Service Worker (с принудительной проверкой обновлений)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
  });
}

// Запуск приложения (строго после асинхронной инициализации Telegram SDK)
async function bootstrap() {
  await initTelegramApp();
  store.refreshConfigStatus();
  store.subscribe(render);

  const invited = store.applyInviteFromHash();
  if (invited && !isTelegramMiniApp()) {
    showToast('Настройки подключены по ссылке!', 'success');
  } else if (!store.isConfigured() && !store.isDemo()) {
    const draft = readConfigDraft();
    if (draft && (draft.url || draft.token)) {
      store.state.tab = 'settings';
    }
  }

  if (store.isDemo()) {
    store.loadDemoMonth(store.state.month);
  }

  render(store.state);
  store.startBackgroundSync();

  if (store.isConfigured()) {
    store.flushQueue().then(() => store.refresh({ force: false }));
  }
}

bootstrap();

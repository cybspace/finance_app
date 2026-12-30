/**
 * Вкладка «Месяц»: единое представление (ЗП 5-го + регулярки + остатки,
 * ЗП 20-го + регулярки + остатки, Доп. траты и черновики).
 */

import {
  PERIOD_LABELS,
  STATUS_LABELS,
  calcPeriod,
  escapeHtml,
  formatMoney,
  formatMoneyInput,
  formatMonthLabel,
  guessDefaultPeriod,
  nextStatus,
  parseMoneyInput,
} from './calc.js';
import { openModal, showToast } from './modal.js';
import { store } from './store.js';
import { haptic, telegramConfirm } from './telegram.js';

function statusIconSvg(status) {
  if (status === 'paid') {
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
  }
  if (status === 'reserved') {
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3a9 9 0 1 0 9 9h-9V3z"/></svg>`;
  }
  return '';
}

function renderPeriodCard(state, periodKey, labelTitle, badgeClass) {
  const calc = calcPeriod(state.regular, state.extra, periodKey);
  const collapsed = Boolean(state.collapsedPeriods[periodKey]);

  const paidPct = calc.totalCount ? Math.round((calc.paidCount / calc.totalCount) * 100) : 0;
  const reservedPct = calc.totalCount ? Math.round((calc.reservedCount / calc.totalCount) * 100) : 0;

  const afterRegClass = calc.afterRegular < 0 ? 'negative' : '';
  const afterExtraClass = calc.afterExtra < 0 ? 'negative' : 'primary';

  const salariesHtml = calc.salaries.length
    ? calc.salaries
        .map(
          (s) => `
        <button type="button" class="salary-row" data-edit-regular="${escapeHtml(s.id)}">
          <div class="salary-row-left">
            <span class="salary-title">${escapeHtml(s.title)}</span>
          </div>
          <span class="salary-amount num">${s.amount > 0 ? formatMoney(s.amount) : 'Ввести ЗП'}</span>
        </button>`
        )
        .join('')
    : `<button type="button" class="salary-row" data-add-salary="${periodKey}">
        <span class="salary-title">Добавить поступление ЗП</span>
        <span class="salary-amount">+</span>
      </button>`;

  const expensesHtml = calc.expenses.length
    ? calc.expenses
        .map(
          (item) => `
        <div class="item-row ${item.status === 'paid' ? 'is-paid' : ''}">
          <button
            type="button"
            class="status-btn ${escapeHtml(item.status)}"
            data-cycle-regular="${escapeHtml(item.id)}"
            aria-label="Сменить статус: ${escapeHtml(STATUS_LABELS[item.status] || '')}"
            title="${escapeHtml(STATUS_LABELS[item.status] || '')}"
          >
            ${statusIconSvg(item.status)}
          </button>
          <button type="button" class="item-main" data-edit-regular="${escapeHtml(item.id)}">
            <div class="item-title">${escapeHtml(item.title)}</div>
            <div class="item-meta">
              ${item.day ? `<span>${item.day}-го</span>` : ''}
              <span class="status-tag ${escapeHtml(item.status)}">${escapeHtml(STATUS_LABELS[item.status] || '')}</span>
            </div>
          </button>
          <button type="button" class="item-amount num" data-edit-regular="${escapeHtml(item.id)}">
            ${formatMoney(item.amount)}
          </button>
        </div>`
        )
        .join('')
    : `<div class="empty-state">Нет регулярных трат в этом периоде</div>`;

  const extraSub = calc.extraCount
    ? `Доп.: ${calc.extraExpense > 0 ? '−' + formatMoney(calc.extraExpense) : ''}${calc.extraIncome > 0 ? (calc.extraExpense > 0 ? ' / ' : '') + '+' + formatMoney(calc.extraIncome) : ''}`
    : 'Доп. трат пока нет';

  return `
    <section class="card">
      <div class="period-header">
        <div class="period-title-row">
          <span class="period-badge ${badgeClass}">${escapeHtml(labelTitle)}</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <button type="button" class="btn btn-secondary btn-sm" data-add-salary="${periodKey}" title="Добавить поступление">+ ЗП</button>
            <button
              type="button"
              class="btn btn-secondary btn-sm debt-group-toggle"
              data-toggle-period="${periodKey}"
              aria-expanded="${!collapsed}"
              title="${collapsed ? 'Развернуть' : 'Свернуть'}"
            >${collapsed ? '+' : '−'}</button>
          </div>
        </div>

        ${
          collapsed
            ? ''
            : `<div class="salary-list">${salariesHtml}</div>

               <div class="kpi-grid">
                 <div class="kpi-box ${afterRegClass}">
                   <div class="kpi-label">После регулярок</div>
                   <div class="kpi-value num">${formatMoney(calc.afterRegular)}</div>
                   <div class="kpi-sub num">Регулярки: ${formatMoney(calc.regularTotal)}</div>
                 </div>
                 <button type="button" class="kpi-box kpi-box-btn ${afterExtraClass}" data-open-extra-breakdown="${periodKey}" title="Показать расчёт остатка">
                   <div class="kpi-label">После доп. трат</div>
                   <div class="kpi-value num">${formatMoney(calc.afterExtra)}</div>
                   <div class="kpi-sub num">${escapeHtml(extraSub)}</div>
                 </button>
               </div>

               ${
                 calc.totalCount > 0
                   ? `<div class="progress-wrap">
                       <div class="progress-meta">
                         <span>Оплачено ${calc.paidCount} из ${calc.totalCount}${calc.reservedCount ? ` · отложено ${calc.reservedCount}` : ''}</span>
                         <span class="num">${calc.unpaidAmount > 0 ? `Осталось ${formatMoney(calc.unpaidAmount)}` : 'Всё оплачено'}</span>
                       </div>
                       <div class="progress-track">
                         <div class="progress-paid" style="width:${paidPct}%"></div>
                         <div class="progress-reserved" style="width:${reservedPct}%"></div>
                       </div>
                     </div>`
                   : ''
               }`
        }
      </div>

      ${
        collapsed
          ? ''
          : `<div class="item-list">${expensesHtml}</div>
             <div class="period-footer-actions">
               <button type="button" class="btn btn-secondary btn-sm btn-block" data-add-regular="${periodKey}">
                 + Добавить регулярку в ${PERIOD_LABELS[periodKey]}
               </button>
             </div>`
      }
    </section>
  `;
}

function renderExtraSection(state) {
  const filter = state.extraFilter || 'all';
  const draftsCount = state.extra.filter((e) => e.period === 'draft' || e.amount === null).length;
  const p1Count = state.extra.filter((e) => e.period === '5-20').length;
  const p2Count = state.extra.filter((e) => e.period === '20-5').length;

  const filtered = state.extra.filter((e) => {
    if (filter === '5-20') return e.period === '5-20';
    if (filter === '20-5') return e.period === '20-5';
    if (filter === 'draft') return e.period === 'draft' || e.amount === null;
    return true;
  });

  const rowsHtml = filtered.length
    ? filtered
        .map((item) => {
          const periodClass = item.period === '5-20' ? 'p1' : item.period === '20-5' ? 'p2' : 'draft';
          const amountHtml =
            item.amount === null
              ? `<span class="item-amount missing">без суммы</span>`
              : `<span class="item-amount num ${item.kind === 'income' ? 'income' : ''}">${item.kind === 'income' ? '+' : '−'}${formatMoney(item.amount)}</span>`;

          return `
            <div class="item-row ${item.status === 'paid' ? 'is-paid' : ''}">
              <button
                type="button"
                class="status-btn ${escapeHtml(item.status)}"
                data-cycle-extra="${escapeHtml(item.id)}"
                aria-label="Сменить статус"
                title="${escapeHtml(STATUS_LABELS[item.status] || '')}"
              >
                ${statusIconSvg(item.status)}
              </button>
              <button type="button" class="item-main" data-edit-extra="${escapeHtml(item.id)}">
                <div class="item-title">${escapeHtml(item.title)}</div>
                <div class="item-meta">
                  <span class="period-badge ${periodClass}" style="padding:1px 7px;font-size:11px;">${escapeHtml(PERIOD_LABELS[item.period] || item.period)}</span>
                  <span class="status-tag ${escapeHtml(item.status)}">${escapeHtml(STATUS_LABELS[item.status] || '')}</span>
                  ${item.note ? `<span>${escapeHtml(item.note)}</span>` : ''}
                </div>
              </button>
              <button type="button" data-edit-extra="${escapeHtml(item.id)}">
                ${amountHtml}
              </button>
            </div>`;
        })
        .join('')
    : `<div class="empty-state">Нет дополнительных трат в этом фильтре.<br>Нажмите <strong>+</strong> внизу справа, чтобы добавить.</div>`;

  const collapsed = Boolean(state.collapsedPeriods.extra);

  return `
    <section class="card">
      <div class="section-header">
        <div class="section-title">Доп. траты (${state.extra.length})</div>
        <div style="display:flex;align-items:center;gap:6px;">
          <button type="button" class="btn btn-primary btn-sm" data-add-extra>+ Добавить</button>
          <button
            type="button"
            class="btn btn-secondary btn-sm debt-group-toggle"
            data-toggle-period="extra"
            aria-expanded="${!collapsed}"
            title="${collapsed ? 'Развернуть' : 'Свернуть'}"
          >${collapsed ? '+' : '−'}</button>
        </div>
      </div>
      ${
        collapsed
          ? ''
          : `<div class="filter-pills">
               <button type="button" class="pill ${filter === 'all' ? 'active' : ''}" data-extra-filter="all">Все (${state.extra.length})</button>
               <button type="button" class="pill ${filter === '5-20' ? 'active' : ''}" data-extra-filter="5-20">5–20 (${p1Count})</button>
               <button type="button" class="pill ${filter === '20-5' ? 'active' : ''}" data-extra-filter="20-5">20–5 (${p2Count})</button>
               <button type="button" class="pill ${filter === 'draft' ? 'active' : ''}" data-extra-filter="draft">Черновики (${draftsCount})</button>
             </div>
             <div class="item-list">${rowsHtml}</div>`
      }
    </section>
  `;
}

export function renderMonthTab(container, state) {
  if (!store.isConfigured() && !store.isDemo()) {
    container.innerHTML = `
      <div class="card empty-card">
        <h2>Подключите Google Таблицу</h2>
        <p>Укажите URL веб-приложения Apps Script и API Token в настройках, либо попробуйте демо-режим с вашими долгами и шаблоном прямо сейчас.</p>
        <button type="button" class="btn btn-primary btn-block" data-go-settings>Открыть настройки подключения</button>
        <button type="button" class="btn btn-secondary btn-block" data-start-demo>Попробовать демо-режим</button>
      </div>
    `;
    bindWelcomeEvents(container);
    return;
  }

  let bannerHtml = '';
  if (store.isDemo()) {
    bannerHtml = `
      <div class="banner warn">
        <span>Демо-режим (данные локально в браузере)</span>
        <button type="button" class="btn btn-secondary btn-sm" data-go-settings>Подключить</button>
      </div>`;
  } else if (state.syncStatus === 'auth_error' && state.syncError) {
    bannerHtml = `
      <div class="banner danger">
        <span>${escapeHtml(state.syncError)}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-go-settings>Настройки</button>
      </div>`;
  } else if (state.syncError) {
    bannerHtml = `
      <div class="banner warn">
        <span>${escapeHtml(state.syncError)}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-retry-sync>Повтор</button>
      </div>`;
  }

  if (state.failedOps && state.failedOps.length > 0) {
    const latestErr = state.failedOps[state.failedOps.length - 1].error || 'Ошибка данных';
    bannerHtml += `
      <div class="banner danger">
        <span>Отклонено операций: ${state.failedOps.length} (${escapeHtml(latestErr)}). Остальная очередь не заблокирована.</span>
        <button type="button" class="btn btn-secondary btn-sm" data-clear-failed>Скрыть</button>
      </div>`;
  }

  // Если месяц ещё не создан (нет ни одной записи в Regular)
  if (state.regular.length === 0 && state.syncStatus !== 'syncing') {
    const prevLabel = formatMonthLabel(state.prevMonth, { short: false });
    const monthLabel = formatMonthLabel(state.month, { short: false });
    container.innerHTML = `
      ${bannerHtml}
      <div class="card empty-card">
        <h2>${escapeHtml(monthLabel)} ещё не начат</h2>
        <p>Создадим период <strong>5–20</strong> и период <strong>20–5</strong> со всеми активными регулярками из вашего шаблона (${state.templates.filter((t) => t.is_active).length} шт.).</p>
        ${
          state.prevDraftsCount > 0
            ? `<label class="checkbox-row">
                <input type="checkbox" id="carry-drafts-cb" checked>
                <span>Перенести черновики из ${escapeHtml(prevLabel)} (${state.prevDraftsCount} шт.)</span>
              </label>`
            : ''
        }
        <button type="button" class="btn btn-primary btn-block" id="btn-init-month">Создать месяц из шаблона</button>
      </div>
      ${state.extra.length > 0 ? renderExtraSection(state) : ''}
    `;
    bindMonthEvents(container, state);
    return;
  }

  container.innerHTML = `
    ${bannerHtml}
    ${renderPeriodCard(state, '5-20', 'ЗП 5-го · период 5–20', 'p1')}
    ${renderPeriodCard(state, '20-5', 'ЗП 20-го · период 20–5', 'p2')}
    ${renderExtraSection(state)}
  `;

  bindMonthEvents(container, state);
}

function bindWelcomeEvents(container) {
  container.querySelector('[data-go-settings]')?.addEventListener('click', () => store.setTab('settings'));
  container.querySelector('[data-start-demo]')?.addEventListener('click', () => {
    store.saveConfig({ url: '', token: '', demoMode: true });
    showToast('Включён демо-режим', 'success');
  });
}

function bindMonthEvents(container, state) {
  container.querySelector('[data-go-settings]')?.addEventListener('click', () => store.setTab('settings'));
  container.querySelector('[data-retry-sync]')?.addEventListener('click', () => {
    store.flushQueue().then(() => store.refresh({ force: true }));
  });
  container.querySelector('[data-clear-failed]')?.addEventListener('click', () => {
    store.clearFailedOps();
  });

  container.querySelector('#btn-init-month')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const carry = Boolean(container.querySelector('#carry-drafts-cb')?.checked);
    btn.disabled = true;
    btn.textContent = 'Создаём месяц...';
    try {
      const res = await store.initMonth({ carryDrafts: carry });
      const msg = res.carriedDrafts ? `Месяц создан, перенесено черновиков: ${res.carriedDrafts}` : 'Месяц создан из шаблона';
      showToast(msg, 'success');
    } catch (err) {
      showToast(err.message || 'Не удалось создать месяц', 'error');
      btn.disabled = false;
      btn.textContent = 'Создать месяц из шаблона';
    }
  });

  // Свернуть/развернуть список регулярок
  container.querySelectorAll('[data-toggle-period]').forEach((btn) => {
    btn.addEventListener('click', () => store.togglePeriodCollapse(btn.dataset.togglePeriod));
  });

  // Расчёт остатка после доп. трат (подробная модалка)
  container.querySelectorAll('[data-open-extra-breakdown]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAfterExtraModal(state, btn.dataset.openExtraBreakdown);
    });
  });

  // Циклическое переключение статуса регулярки
  container.querySelectorAll('[data-cycle-regular]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.regular.find((r) => r.id === btn.dataset.cycleRegular);
      if (!item) return;
      haptic('light');
      const next = nextStatus(item.status);
      store.upsertRegular({ id: item.id, status: next });
    });
  });

  // Редактирование ЗП или регулярки
  container.querySelectorAll('[data-edit-regular]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.regular.find((r) => r.id === btn.dataset.editRegular);
      if (item) openRegularModal(item);
    });
  });

  // Добавить поступление ЗП / регулярку
  container.querySelectorAll('[data-add-salary]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const period = btn.dataset.addSalary;
      openRegularModal({
        month: state.month,
        period,
        kind: 'salary',
        day: period === '5-20' ? 5 : 20,
        title: period === '5-20' ? 'ЗП 5-го' : 'ЗП 20-го',
        amount: 0,
        status: 'paid',
      });
    });
  });

  container.querySelectorAll('[data-add-regular]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const period = btn.dataset.addRegular;
      openRegularModal({
        month: state.month,
        period,
        kind: 'expense',
        day: period === '5-20' ? 10 : 20,
        title: '',
        amount: 0,
        status: 'pending',
      });
    });
  });

  // Фильтры доп. трат
  container.querySelectorAll('[data-extra-filter]').forEach((btn) => {
    btn.addEventListener('click', () => store.setExtraFilter(btn.dataset.extraFilter));
  });

  // Добавить / редактировать / сменить статус доп. траты
  container.querySelector('[data-add-extra]')?.addEventListener('click', () => openExtraModal());

  container.querySelectorAll('[data-cycle-extra]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.extra.find((e) => e.id === btn.dataset.cycleExtra);
      if (!item) return;
      haptic('light');
      store.upsertExtra({ id: item.id, status: nextStatus(item.status) });
    });
  });

  container.querySelectorAll('[data-edit-extra]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.extra.find((e) => e.id === btn.dataset.editExtra);
      if (item) openExtraModal(item);
    });
  });
}

// ============================================================================
// Модальные окна
// ============================================================================

function openAfterExtraModal(state, periodKey) {
  const calc = calcPeriod(state.regular, state.extra, periodKey);
  const items = state.extra.filter(
    (e) => e.period === periodKey && e.amount !== null && e.amount !== ''
  );
  const halfAfterExtra = Math.round((calc.afterExtra / 2) * 100) / 100;

  const itemsHtml = items.length
    ? items
        .map((e) => {
          const isIncome = e.kind === 'income';
          return `
            <div class="breakdown-row">
              <span>${escapeHtml(e.title)}</span>
              <span class="num ${isIncome ? 'income' : ''}">${isIncome ? '+' : '−'}${formatMoney(e.amount)}</span>
            </div>`;
        })
        .join('')
    : `<div class="breakdown-row muted"><span>Доп. трат с суммой нет</span><span class="num">0 ₽</span></div>`;

  openModal({
    title: `Остаток после доп. трат (${PERIOD_LABELS[periodKey]})`,
    bodyHtml: `
      <div class="breakdown-list">
        <div class="breakdown-row strong">
          <span>После регулярок</span>
          <span class="num">${formatMoney(calc.afterRegular)}</span>
        </div>
        <div class="breakdown-section">
          <div class="breakdown-section-label">Доп. операции</div>
          ${itemsHtml}
        </div>
        <div class="breakdown-row total">
          <span>После доп. трат</span>
          <span class="num">${formatMoney(calc.afterExtra)}</span>
        </div>
        <div class="breakdown-row split">
          <span>Поделено на 2</span>
          <span class="num">${formatMoney(halfAfterExtra)}</span>
        </div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-primary btn-block" id="btn-close-breakdown">Закрыть</button>
      </div>
    `,
    onMount(sheet, close) {
      sheet.querySelector('#btn-close-breakdown')?.addEventListener('click', close);
    },
  });
}

export function openRegularModal(item) {
  const isNew = !item.id;
  const isSalary = item.kind === 'salary';
  const title = isNew
    ? (isSalary ? 'Новое поступление ЗП' : 'Новая регулярная трата')
    : (isSalary ? 'Поступление ЗП' : 'Регулярная трата');

  openModal({
    title,
    bodyHtml: `
      <form id="regular-form">
        <div class="form-group">
          <label class="form-label" for="reg-title">Название</label>
          <input id="reg-title" class="input" type="text" required value="${escapeHtml(item.title || '')}" placeholder="${isSalary ? 'Например, ЗП 5-го' : 'Например, Аренда квартиры'}">
        </div>
        <div class="form-group">
          <label class="form-label" for="reg-amount">Сумма, ₽</label>
          <input id="reg-amount" class="input num" type="text" inputmode="text" value="${item.amount > 0 ? escapeHtml(formatMoneyInput(item.amount)) : ''}" placeholder="0 или 20+20">
        </div>
        <div class="form-group">
          <label class="form-label">Период</label>
          <div class="segmented" data-seg="period">
            <button type="button" class="seg-btn ${item.period === '5-20' ? 'active' : ''}" data-val="5-20">5–20 (ЗП 5-го)</button>
            <button type="button" class="seg-btn ${item.period === '20-5' ? 'active' : ''}" data-val="20-5">20–5 (ЗП 20-го)</button>
          </div>
        </div>
        ${
          !isSalary
            ? `<div class="form-group">
                <label class="form-label">Статус</label>
                <div class="segmented" data-seg="status">
                  <button type="button" class="seg-btn ${item.status === 'pending' ? 'active' : ''}" data-val="pending">Не оплачено</button>
                  <button type="button" class="seg-btn ${item.status === 'reserved' ? 'active' : ''}" data-val="reserved">Отложил</button>
                  <button type="button" class="seg-btn ${item.status === 'paid' ? 'active' : ''}" data-val="paid">Оплачено</button>
                </div>
              </div>
              <div class="form-group">
                <label class="form-label" for="reg-day">Число месяца (ориентир)</label>
                <input id="reg-day" class="input num" type="number" min="1" max="31" value="${item.day || 10}">
              </div>`
            : ''
        }
        <div class="modal-actions">
          ${!isNew ? `<button type="button" class="btn btn-danger" id="reg-delete">Удалить</button>` : ''}
          <button type="submit" class="btn btn-primary">Сохранить</button>
        </div>
      </form>
    `,
    onMount(sheet, close) {
      let period = item.period || '5-20';
      let status = item.status || (isSalary ? 'paid' : 'pending');

      sheet.querySelectorAll('[data-seg="period"] .seg-btn').forEach((b) => {
        b.addEventListener('click', () => {
          period = b.dataset.val;
          sheet.querySelectorAll('[data-seg="period"] .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
        });
      });

      sheet.querySelectorAll('[data-seg="status"] .seg-btn').forEach((b) => {
        b.addEventListener('click', () => {
          status = b.dataset.val;
          sheet.querySelectorAll('[data-seg="status"] .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
        });
      });

      const amtInput = sheet.querySelector('#reg-amount');
      if (!isNew && isSalary) setTimeout(() => amtInput?.focus(), 60);

      sheet.querySelector('#reg-delete')?.addEventListener('click', async () => {
        if (await telegramConfirm(`Удалить «${item.title}»?`)) {
          store.deleteRegular(item.id);
          close();
          showToast('Удалено');
        }
      });

      sheet.querySelector('#regular-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const nameVal = sheet.querySelector('#reg-title').value.trim();
        const amountVal = parseMoneyInput(amtInput.value, { allowEmpty: false });
        if (!nameVal) return showToast('Введите название', 'error');
        if (Number.isNaN(amountVal)) return showToast('Некорректная сумма', 'error');
        const dayInput = sheet.querySelector('#reg-day');
        const dayVal = dayInput ? parseInt(dayInput.value, 10) || item.day || 10 : (period === '5-20' ? 5 : 20);

        store.upsertRegular({
          id: item.id,
          month: item.month || store.state.month,
          period,
          kind: item.kind,
          day: Math.min(31, Math.max(1, dayVal)),
          title: nameVal,
          amount: amountVal,
          status,
          sort_order: item.sort_order,
        });
        close();
      });
    },
  });
}

export function openExtraModal(existing = null) {
  const isNew = !existing;
  const defaultPeriod = existing ? existing.period : guessDefaultPeriod();
  const item = existing || {
    month: store.state.month,
    period: defaultPeriod,
    kind: 'expense',
    title: '',
    amount: null,
    status: 'pending',
    note: '',
  };

  openModal({
    title: isNew ? 'Новая доп. трата' : 'Доп. трата',
    bodyHtml: `
      <form id="extra-form">
        <div class="form-group">
          <label class="form-label" for="ex-title">Название</label>
          <input id="ex-title" class="input" type="text" required value="${escapeHtml(item.title)}" placeholder="Например, Подгузники или Детский сад">
        </div>
        <div class="form-group">
          <label class="form-label" for="ex-amount">Сумма, ₽ (можно оставить пустой для черновика)</label>
          <input id="ex-amount" class="input num" type="text" inputmode="text" value="${item.amount !== null ? escapeHtml(formatMoneyInput(item.amount)) : ''}" placeholder="Пусто = черновик, или 20+20">
        </div>
        <div class="form-group">
          <label class="form-label">Период ЗП</label>
          <div class="segmented" data-seg="period">
            <button type="button" class="seg-btn ${item.period === '5-20' ? 'active' : ''}" data-val="5-20">5–20</button>
            <button type="button" class="seg-btn ${item.period === '20-5' ? 'active' : ''}" data-val="20-5">20–5</button>
            <button type="button" class="seg-btn ${item.period === 'draft' ? 'active' : ''}" data-val="draft">Черновик</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Тип</label>
          <div class="segmented" data-seg="kind">
            <button type="button" class="seg-btn ${item.kind === 'expense' ? 'active' : ''}" data-val="expense">Расход</button>
            <button type="button" class="seg-btn ${item.kind === 'income' ? 'active' : ''}" data-val="income">Доход (+)</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Статус</label>
          <div class="segmented" data-seg="status">
            <button type="button" class="seg-btn ${item.status === 'pending' ? 'active' : ''}" data-val="pending">Не оплачено</button>
            <button type="button" class="seg-btn ${item.status === 'reserved' ? 'active' : ''}" data-val="reserved">Отложил</button>
            <button type="button" class="seg-btn ${item.status === 'paid' ? 'active' : ''}" data-val="paid">Оплачено</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="ex-note">Комментарий (необязательно)</label>
          <input id="ex-note" class="input" type="text" value="${escapeHtml(item.note || '')}" placeholder="Короткая заметка">
        </div>
        <div class="modal-actions">
          ${!isNew ? `<button type="button" class="btn btn-danger" id="ex-delete">Удалить</button>` : ''}
          <button type="submit" class="btn btn-primary">Сохранить</button>
        </div>
      </form>
    `,
    onMount(sheet, close) {
      let period = item.period;
      let kind = item.kind;
      let status = item.status;

      const bindSeg = (name, cb) => {
        sheet.querySelectorAll(`[data-seg="${name}"] .seg-btn`).forEach((b) => {
          b.addEventListener('click', () => {
            cb(b.dataset.val);
            sheet.querySelectorAll(`[data-seg="${name}"] .seg-btn`).forEach((x) => x.classList.toggle('active', x === b));
          });
        });
      };

      bindSeg('period', (v) => { period = v; });
      bindSeg('kind', (v) => { kind = v; });
      bindSeg('status', (v) => { status = v; });

      if (isNew) setTimeout(() => sheet.querySelector('#ex-title')?.focus(), 60);

      sheet.querySelector('#ex-delete')?.addEventListener('click', async () => {
        if (await telegramConfirm(`Удалить «${item.title}»?`)) {
          store.deleteExtra(item.id);
          close();
          showToast('Удалено');
        }
      });

      sheet.querySelector('#extra-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const titleVal = sheet.querySelector('#ex-title').value.trim();
        const amountVal = parseMoneyInput(sheet.querySelector('#ex-amount').value, { allowEmpty: true });
        const noteVal = sheet.querySelector('#ex-note').value.trim();

        if (!titleVal) return showToast('Введите название', 'error');
        if (Number.isNaN(amountVal)) return showToast('Некорректная сумма', 'error');

        store.upsertExtra({
          id: item.id,
          month: item.month || store.state.month,
          period,
          kind,
          title: titleVal,
          amount: amountVal,
          status,
          note: noteVal,
        });
        close();
      });
    },
  });
}

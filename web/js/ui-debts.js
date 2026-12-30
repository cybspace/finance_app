/**
 * Вкладка «Долги»: аналитика, приоритетность погашения, графики кредитов/рассрочек,
 * контроль грейс-периода по кредитным картам и умное погашение.
 */

import {
  escapeHtml,
  formatMoney,
  formatMoneyInput,
  formatShortDate,
  parseMoneyInput,
  round2,
} from './calc.js';
import {
  analyzeDebt,
  buildDebtSchedule,
  calcAnnuityPayment,
  calcDebtsAnalytics,
  calcRemainingMonthsToDate,
  DEBT_SORT_MODES,
  DEBT_TYPE_LABELS,
  DEBT_TYPES,
  formatDaysLeft,
  formatIsoDateRu,
  formatMonthsTerm,
  formatMonthYearRu,
  formatPercent,
  getNextPaymentDate,
  normalizeDebt,
  simulateEarlyRepayment,
  startOfToday,
  toIsoDate,
} from './debts-calc.js';
import { openModal, showToast } from './modal.js';
import { store } from './store.js';
import { telegramConfirm } from './telegram.js';

const collapsedDebtSections = {
  active: false,
  unused: false,
  archived: false,
};

function renderCollapsibleSection(key, title, count, bodyHtml) {
  const isCollapsed = Boolean(collapsedDebtSections[key]);
  return `
    <section class="card debt-group-card">
      <div class="debt-group-header">
        <span class="debt-group-title">${escapeHtml(title)} (${count})</span>
        <button
          type="button"
          class="btn btn-secondary btn-sm debt-group-toggle"
          data-toggle-debt-section="${key}"
          aria-expanded="${!isCollapsed}"
          title="${isCollapsed ? 'Развернуть' : 'Свернуть'}"
        >${isCollapsed ? '+' : '−'}</button>
      </div>
      ${isCollapsed ? '' : `<div class="debt-group-body">${bodyHtml}</div>`}
    </section>
  `;
}

export function renderDebtsTab(container, state) {
  const sortMode = state.debtsSort || 'smart';
  const analytics = calcDebtsAnalytics(state.debts, { sortMode });

  const unusedCards = analytics.items.filter(
    (item) => item.type === 'credit_card' && item.debt.amount <= 0
  );
  const activeDebts = analytics.items.filter(
    (item) => !(item.type === 'credit_card' && item.debt.amount <= 0)
  );

  const heroHtml = renderHeroCard(analytics);
  const controlsHtml = activeDebts.length
    ? renderSortAndHint(analytics, sortMode)
    : '';
  const activeHtml = activeDebts.length
    ? renderCollapsibleSection(
        'active',
        'Действующие долги',
        activeDebts.length,
        activeDebts.map((item) => renderDebtCard(item, sortMode, { embedded: true })).join('')
      )
    : `<div class="card empty-state">Активных долгов нет. Нажмите <strong>+</strong>, чтобы добавить кредит, рассрочку или карту.</div>`;
  const unusedHtml = unusedCards.length
    ? renderCollapsibleSection(
        'unused',
        'Неиспользовано',
        unusedCards.length,
        unusedCards.map((item) => renderDebtCard(item, sortMode, { embedded: true })).join('')
      )
    : '';
  const archivedHtml = renderArchivedSection(analytics.archived);

  container.innerHTML = `${heroHtml}${controlsHtml}${activeHtml}${unusedHtml}${archivedHtml}`;

  // Сворачивание/разворачивание секций долгов
  container.querySelectorAll('[data-toggle-debt-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.toggleDebtSection;
      collapsedDebtSections[key] = !collapsedDebtSections[key];
      renderDebtsTab(container, state);
    });
  });

  // Обработчики сортировки
  container.querySelectorAll('[data-debt-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setDebtsSort(btn.dataset.debtSort);
    });
  });

  // Кнопки карточек
  container.querySelectorAll('[data-pay-debt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const debt = state.debts.find((d) => d.id === btn.dataset.payDebt);
      if (debt) openPayDebtModal(debt);
    });
  });

  container.querySelectorAll('[data-schedule-debt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const debt = state.debts.find((d) => d.id === btn.dataset.scheduleDebt);
      if (debt) openScheduleModal(debt);
    });
  });

  container.querySelectorAll('[data-edit-debt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const debt = state.debts.find((d) => d.id === btn.dataset.editDebt);
      if (debt) openDebtModal(debt);
    });
  });

  container.querySelectorAll('[data-restore-debt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.upsertDebt({ id: btn.dataset.restoreDebt, is_active: true });
      showToast('Долг возвращён в активные', 'success');
    });
  });
}

// ============================================================================
// Hero-сводка и панель приоритетов
// ============================================================================

function renderHeroCard(analytics) {
  const nearest = analytics.nearestEvent;
  let nearestHtml = '';
  if (nearest) {
    const isGrace = nearest.kind === 'grace';
    const urgent = nearest.daysLeft <= 7;
    const prefix = isGrace ? 'Грейс до' : 'Ближайший платёж';
    const amtText = nearest.amount !== null && nearest.amount > 0 ? ` · ${formatMoney(nearest.amount)}` : '';
    nearestHtml = `
      <div class="hero-event ${urgent || isGrace ? 'is-alert' : ''}">
        <span class="hero-event-dot ${nearest.daysLeft <= 3 || (isGrace && nearest.daysLeft <= 14) ? 'danger' : (urgent || isGrace ? 'warn' : 'ok')}"></span>
        <span class="hero-event-text">
          ${escapeHtml(prefix)} <strong>${escapeHtml(formatIsoDateRu(nearest.dateIso))}</strong> (${escapeHtml(formatDaysLeft(nearest.daysLeft))}) — ${escapeHtml(nearest.debtName)}<span class="num">${escapeHtml(amtText)}</span>
        </span>
      </div>
    `;
  }

  const hasAnalyticsMetrics = analytics.monthlyLoadTotal > 0 || analytics.monthlyInterestTotal > 0;

  return `
    <section class="hero-card">
      <div class="hero-label">Всего долгов и кредитов</div>
      <div class="hero-amount num">${formatMoney(analytics.total)}</div>
      ${
        analytics.hasMortgage
          ? `<div class="hero-split">
              <div>
                <div class="hero-sub-label">Без ипотеки</div>
                <div class="hero-sub-val num">${formatMoney(analytics.withoutMortgage)}</div>
              </div>
              <div>
                <div class="hero-sub-label">Ипотека</div>
                <div class="hero-sub-val num">${formatMoney(analytics.mortgage)}</div>
              </div>
            </div>`
          : ''
      }
      ${
        hasAnalyticsMetrics
          ? `<div class="hero-metrics">
              <div>
                <div class="hero-sub-label">Платежи / мес</div>
                <div class="hero-sub-val num">${formatMoney(analytics.monthlyLoadTotal)}</div>
              </div>
              <div>
                <div class="hero-sub-label">Потери на % / мес</div>
                <div class="hero-sub-val num ${analytics.monthlyInterestTotal > 0 ? 'hero-warn' : ''}">${formatMoney(analytics.monthlyInterestTotal)}</div>
              </div>
              ${
                analytics.remainingInterestTotal > 0
                  ? `<div>
                      <div class="hero-sub-label">Осталось %</div>
                      <div class="hero-sub-val num">${formatMoney(analytics.remainingInterestTotal)}</div>
                    </div>`
                  : ''
              }
            </div>`
          : ''
      }
      ${nearestHtml}
    </section>
  `;
}

function renderSortAndHint(analytics, sortMode) {
  const pillsHtml = DEBT_SORT_MODES.map(
    (m) => `<button type="button" class="pill ${sortMode === m.id ? 'active' : ''}" data-debt-sort="${m.id}">${escapeHtml(m.label)}</button>`
  ).join('');

  let hintHtml = '';
  const top = analytics.topPriority;
  if (sortMode === 'smart' && top && top.debt.amount > 0) {
    const toneClass = top.priorityLevel === 'critical' ? 'danger' : (top.priorityLevel === 'high' ? 'warn' : 'info');
    hintHtml = `
      <div class="banner ${toneClass} debt-priority-banner">
        <div>
          <strong>Приоритет #1: ${escapeHtml(top.debt.name)}</strong>
          <div class="debt-priority-sub">${escapeHtml(top.priorityReason)}</div>
        </div>
      </div>
    `;
  } else if (sortMode === 'avalanche') {
    hintHtml = `<div class="debt-sort-note">Метод «Лавина»: сначала самые дорогие по % — максимальная экономия на переплате.</div>`;
  } else if (sortMode === 'snowball') {
    hintHtml = `<div class="debt-sort-note">Метод «Снежный ком»: сначала самый маленький остаток — быстрее освобождается платёж.</div>`;
  } else if (sortMode === 'date') {
    hintHtml = `<div class="debt-sort-note">Сортировка по ближайшей дате платежа или окончания грейс-периода.</div>`;
  }

  return `
    <div class="debt-controls">
      <div class="filter-pills debt-sort-pills">${pillsHtml}</div>
      ${hintHtml}
    </div>
  `;
}

// ============================================================================
// Карточка долга
// ============================================================================

function renderDebtCard(item, sortMode, { embedded = false } = {}) {
  const { debt, type, typeLabel, schedule, card } = item;

  // Бейджи: тип, ставка, приоритет #1
  const typeBadgeClass =
    type === 'mortgage' ? 'type-mortgage'
      : type === 'credit_card' ? 'type-card'
        : type === 'installment' ? 'type-installment'
          : type === 'loan' ? 'type-loan'
            : 'type-other';

  let rateBadgeHtml = '';
  if (type === 'installment') {
    rateBadgeHtml = `<span class="debt-badge rate-zero">0%</span>`;
  } else if (type === 'credit_card') {
    if (card.graceStatus === 'active' || card.graceStatus === 'soon' || card.graceStatus === 'critical') {
      rateBadgeHtml = `<span class="debt-badge ${card.graceStatus === 'critical' ? 'rate-danger' : 'rate-grace'}">0% → ${card.rate > 0 ? formatPercent(card.rate) : '—'}</span>`;
    } else if (card.rate > 0) {
      rateBadgeHtml = `<span class="debt-badge rate-danger">${formatPercent(card.rate)}</span>`;
    }
  } else if (item.effectiveRate > 0) {
    const rateCls = item.effectiveRate >= 18 ? 'rate-danger' : (item.effectiveRate >= 10 ? 'rate-warn' : 'rate-low');
    rateBadgeHtml = `<span class="debt-badge ${rateCls}">${formatPercent(item.effectiveRate)}</span>`;
  }

  let rankBadgeHtml = '';
  if (debt.amount > 0 && item.priorityRank === 1 && sortMode === 'smart') {
    rankBadgeHtml = `<span class="debt-badge rank-top">#1 к погашению</span>`;
  } else if (debt.amount > 0 && item.priorityRank && item.priorityRank <= 3 && sortMode === 'smart') {
    rankBadgeHtml = `<span class="debt-badge rank-sub">#${item.priorityRank}</span>`;
  }

  // Блок деталей по типу долга
  let detailsHtml = '';

  if (type === 'credit_card' && card) {
    detailsHtml = renderCreditCardDetails(item);
  } else if (type === 'loan' || type === 'mortgage' || type === 'installment') {
    detailsHtml = renderLoanDetails(item);
  } else if (item.nextPaymentDate) {
    detailsHtml = `
      <div class="debt-info-box">
        <div class="debt-info-row">
          <span class="debt-info-label">Срок возврата</span>
          <span class="debt-info-val">${escapeHtml(formatIsoDateRu(item.nextPaymentDate, { withYear: true }))} (${escapeHtml(formatDaysLeft(item.daysUntilPayment))})</span>
        </div>
      </div>
    `;
  }

  const canShowSchedule = Boolean(schedule && schedule.valid && schedule.rows.length > 0);

  const cardClass = embedded
    ? `debt-card debt-card-embedded ${item.priorityLevel === 'critical' ? 'is-critical' : ''}`
    : `card debt-card ${item.priorityLevel === 'critical' ? 'is-critical' : ''}`;

  return `
    <article class="${cardClass}">
      <div class="debt-top">
        <div class="debt-head-left">
          <div class="debt-name">
            <span>${escapeHtml(debt.name)}</span>
          </div>
          <div class="debt-badges">
            <span class="debt-badge ${typeBadgeClass}">${escapeHtml(typeLabel)}</span>
            ${rateBadgeHtml}
            ${rankBadgeHtml}
          </div>
        </div>
        <div class="debt-amount num">${formatMoney(debt.amount)}</div>
      </div>

      ${detailsHtml}

      <div class="item-meta">
        ${debt.updated_at ? `<span>Обновлено ${escapeHtml(formatShortDate(debt.updated_at))}</span>` : ''}
        ${debt.note ? `<span>· ${escapeHtml(debt.note)}</span>` : ''}
      </div>

      <div class="debt-actions">
        <button type="button" class="btn btn-primary btn-sm" style="flex:1;" data-pay-debt="${escapeHtml(debt.id)}">Внести платёж</button>
        ${
          canShowSchedule
            ? `<button type="button" class="btn btn-secondary btn-sm" data-schedule-debt="${escapeHtml(debt.id)}">График</button>`
            : ''
        }
        <button type="button" class="btn btn-secondary btn-sm" data-edit-debt="${escapeHtml(debt.id)}">Изменить</button>
      </div>
    </article>
  `;
}

function renderLoanDetails(item) {
  const { debt, type, schedule } = item;
  if (debt.amount <= 0) {
    return `<div class="debt-info-box"><div class="debt-info-note">Остаток погашен — можно перенести в архив.</div></div>`;
  }

  if (schedule && schedule.reason === 'PAYMENT_TOO_LOW') {
    return `
      <div class="debt-info-box is-danger">
        <div class="debt-info-row">
          <span class="debt-info-label">Платёж меньше процентов</span>
          <span class="debt-info-val num">мин. > ${formatMoney(schedule.minInterestPayment)}</span>
        </div>
        <div class="debt-info-note">Увеличьте сумму платежа или проверьте ставку в настройках кредита.</div>
      </div>
    `;
  }

  const rows = [];

  if (item.nextPaymentDate || item.nextPaymentAmount) {
    const dueUrgent = item.daysUntilPayment !== null && item.daysUntilPayment <= 5;
    const datePart = item.nextPaymentDate
      ? `${formatIsoDateRu(item.nextPaymentDate)} (${formatDaysLeft(item.daysUntilPayment)})`
      : 'Ежемесячно';
    const amtPart = item.nextPaymentAmount ? formatMoney(item.nextPaymentAmount) : '';
    rows.push(`
      <div class="debt-info-row">
        <span class="debt-info-label">Ближайший платёж</span>
        <span class="debt-info-val num ${dueUrgent ? 'text-warn' : ''}">${escapeHtml(datePart)}${amtPart ? ` · ${escapeHtml(amtPart)}` : ''}</span>
      </div>
    `);
    if (type !== 'installment' && item.nextInterest !== null && item.nextInterest > 0) {
      rows.push(`
        <div class="debt-info-sub num">
          В тело ${formatMoney(item.nextPrincipal)} · на проценты ${formatMoney(item.nextInterest)}
        </div>
      `);
    }
  }

  if (schedule && schedule.valid && schedule.remainingMonths > 0) {
    const endLabel = schedule.payoffDate ? `до ${formatMonthYearRu(schedule.payoffDate)}` : '';
    const interestPart = type !== 'installment' && schedule.totalInterest > 0
      ? ` · переплата ${formatMoney(schedule.totalInterest)}`
      : '';
    rows.push(`
      <div class="debt-info-row">
        <span class="debt-info-label">Осталось по графику</span>
        <span class="debt-info-val num">${escapeHtml(formatMonthsTerm(schedule.remainingMonths))} ${escapeHtml(endLabel)}${escapeHtml(interestPart)}</span>
      </div>
    `);
  } else if (!debt.monthly_payment && !debt.end_date) {
    rows.push(`
      <div class="debt-info-note">Нажмите «Изменить» и укажите платёж или дату закрытия, чтобы построить график.</div>
    `);
  }

  return rows.length ? `<div class="debt-info-box">${rows.join('')}</div>` : '';
}

function renderCreditCardDetails(item) {
  const { debt, card } = item;
  const rows = [];

  if (debt.amount <= 0) {
    if (card.creditLimit) {
      rows.push(`
        <div class="debt-info-row">
          <span class="debt-info-label">Лимит свободен полностью</span>
          <span class="debt-info-val num">${formatMoney(card.creditLimit)}</span>
        </div>
      `);
    } else {
      rows.push(`<div class="debt-info-note">Задолженность 0 ₽.</div>`);
    }
    return `<div class="debt-info-box">${rows.join('')}</div>`;
  }

  let boxTone = '';
  if (card.graceStatus === 'expired') {
    boxTone = 'is-danger';
    rows.push(`
      <div class="debt-info-row">
        <span class="debt-info-label">Грейс-период истёк</span>
        <span class="debt-info-val text-danger">${escapeHtml(formatIsoDateRu(card.graceEndDate, { withYear: true }))} (${escapeHtml(formatDaysLeft(card.daysToGraceEnd))})</span>
      </div>
    `);
    if (card.rate > 0) {
      rows.push(`
        <div class="debt-info-sub num text-danger">
          Начисляется ${formatPercent(card.rate)} · ~${formatMoney(card.monthlyInterestNow)}/мес
        </div>
      `);
    }
  } else if (card.graceStatus === 'critical' || card.graceStatus === 'soon' || card.graceStatus === 'active') {
    if (card.graceStatus === 'critical') boxTone = 'is-danger';
    else if (card.graceStatus === 'soon') boxTone = 'is-warn';

    rows.push(`
      <div class="debt-info-row">
        <span class="debt-info-label">Беспроцентный период до</span>
        <span class="debt-info-val ${card.graceStatus === 'critical' ? 'text-danger' : (card.graceStatus === 'soon' ? 'text-warn' : '')}">
          ${escapeHtml(formatIsoDateRu(card.graceEndDate, { withYear: true }))} (${escapeHtml(formatDaysLeft(card.daysToGraceEnd))})
        </span>
      </div>
    `);

    const subParts = [];
    if (card.savePerMonth && card.savePerMonth > 0) {
      subParts.push(
        card.daysToGraceEnd <= 30
          ? `Закрыть ${formatMoney(debt.amount)}`
          : `Откладывать ~${formatMoney(card.savePerMonth)}/мес`
      );
    }
    if (card.rate > 0) {
      subParts.push(`после грейса ${formatPercent(card.rate)} (~${formatMoney(card.postGraceMonthlyInterest)}/мес)`);
    }
    if (subParts.length) {
      rows.push(`<div class="debt-info-sub num">${escapeHtml(subParts.join(' · '))}</div>`);
    }
  } else if (card.rate > 0) {
    boxTone = 'is-warn';
    rows.push(`
      <div class="debt-info-row">
        <span class="debt-info-label">Проценты по карте</span>
        <span class="debt-info-val num text-danger">${formatPercent(card.rate)} · ~${formatMoney(card.monthlyInterestNow)}/мес</span>
      </div>
    `);
  } else {
    rows.push(`<div class="debt-info-note">Укажите дату окончания грейса и ставку, чтобы отслеживать дедлайн.</div>`);
  }

  if (card.minPayment && card.minPayment > 0) {
    const minDate = card.nextPaymentDate
      ? `${formatIsoDateRu(card.nextPaymentDate)} (${formatDaysLeft(card.daysUntilPayment)})`
      : 'ежемесячно';
    rows.push(`
      <div class="debt-info-row">
        <span class="debt-info-label">Мин. платёж</span>
        <span class="debt-info-val num">${escapeHtml(minDate)} · ${formatMoney(card.minPayment)}</span>
      </div>
    `);
  }

  if (card.creditLimit) {
    const pct = Math.min(100, card.utilizationPct || 0);
    const barCls = pct >= 80 ? 'danger' : (pct >= 50 ? 'warn' : 'ok');
    rows.push(`
      <div class="debt-limit-wrap">
        <div class="debt-limit-meta num">
          <span>Лимит ${formatMoney(card.creditLimit)}</span>
          <span>Занято ${card.utilizationPct}% · свободно ${formatMoney(card.availableLimit)}</span>
        </div>
        <div class="progress-track">
          <div class="debt-limit-bar ${barCls}" style="width:${pct}%"></div>
        </div>
      </div>
    `);
  }

  return `<div class="debt-info-box ${boxTone}">${rows.join('')}</div>`;
}

function renderArchivedSection(archived) {
  if (!archived.length) return '';
  const bodyHtml = `
    <div class="item-list">
      ${archived
        .map(
          (debt) => `
        <div class="item-row is-paid">
          <button type="button" class="item-main" data-edit-debt="${escapeHtml(debt.id)}">
            <div class="item-title">${escapeHtml(debt.name)}</div>
            <div class="item-meta"><span>${escapeHtml(DEBT_TYPE_LABELS[debt.debt_type] || 'Долг')} · в архиве</span></div>
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-restore-debt="${escapeHtml(debt.id)}">Вернуть</button>
        </div>`
        )
        .join('')}
    </div>
  `;
  return renderCollapsibleSection('archived', 'Закрытые долги', archived.length, bodyHtml);
}

// ============================================================================
// Модалка «Внести платёж» (плановый с % / досрочный в тело)
// ============================================================================

function openPayDebtModal(rawDebt) {
  const debt = normalizeDebt(rawDebt);
  const analysis = analyzeDebt(debt);
  const isInterestLoan = (debt.debt_type === 'loan' || debt.debt_type === 'mortgage') && (debt.interest_rate || 0) > 0;
  const defaultPay = analysis.nextPaymentAmount || debt.monthly_payment || '';
  const defaultInterest = isInterestLoan && analysis.nextInterest !== null ? analysis.nextInterest : 0;

  openModal({
    title: `Погашение: ${debt.name}`,
    bodyHtml: `
      <form id="pay-debt-form">
        <div class="form-group">
          <label class="form-label">Текущий остаток долга</label>
          <div class="num" style="font-size:20px;font-weight:800;">${formatMoney(debt.amount)}</div>
        </div>

        ${
          isInterestLoan
            ? `<div class="form-group">
                <label class="form-label">Тип платежа</label>
                <div class="segmented" data-seg="pay-mode">
                  <button type="button" class="seg-btn active" data-val="scheduled">Плановый</button>
                  <button type="button" class="seg-btn" data-val="early">Досрочно (в тело)</button>
                </div>
              </div>`
            : ''
        }

        <div class="form-group">
          <div class="label-row">
            <label class="form-label" for="pay-amount">Сумма платежа, ₽</label>
            ${
              debt.amount > 0
                ? `<button type="button" class="link-btn" id="btn-pay-full">Закрыть полностью</button>`
                : ''
            }
          </div>
          <input id="pay-amount" class="input num" type="text" inputmode="decimal" required value="${defaultPay ? escapeHtml(formatMoneyInput(defaultPay)) : ''}" placeholder="Например, 15000">
        </div>

        ${
          isInterestLoan
            ? `<div class="form-group" id="pay-interest-group">
                <label class="form-label" for="pay-interest">Из них проценты за месяц, ₽ (расчёт)</label>
                <input id="pay-interest" class="input num" type="text" inputmode="decimal" value="${escapeHtml(formatMoneyInput(defaultInterest))}" placeholder="0">
                <div class="helper-text">Из остатка долга вычитается только тело (платёж минус проценты). При желании поправьте по выписке банка.</div>
              </div>`
            : ''
        }

        <div id="pay-preview" class="debt-preview-box num"></div>

        <div class="modal-actions">
          <button type="submit" class="btn btn-primary">Обновить остаток</button>
        </div>
      </form>
    `,
    onMount(sheet, close) {
      let mode = isInterestLoan ? 'scheduled' : 'early';
      const amountInput = sheet.querySelector('#pay-amount');
      const interestGroup = sheet.querySelector('#pay-interest-group');
      const interestInput = sheet.querySelector('#pay-interest');
      const previewEl = sheet.querySelector('#pay-preview');

      const updatePreview = () => {
        const pay = parseMoneyInput(amountInput.value, { allowEmpty: false });
        if (Number.isNaN(pay) || pay <= 0) {
          previewEl.innerHTML = `<div>Новый остаток: <strong>${formatMoney(debt.amount)}</strong></div>`;
          return;
        }

        if (isInterestLoan && mode === 'scheduled') {
          const interestVal = parseMoneyInput(interestInput.value, { allowEmpty: false });
          const safeInterest = Number.isNaN(interestVal) ? 0 : interestVal;
          const principalPart = Math.max(0, round2(pay - safeInterest));
          const next = Math.max(0, round2(debt.amount - principalPart));
          previewEl.innerHTML = `
            <div>В тело долга: <strong>${formatMoney(principalPart)}</strong> · проценты: ${formatMoney(safeInterest)}</div>
            <div>Новый остаток: <strong>${formatMoney(next)}</strong></div>
          `;
        } else {
          const next = Math.max(0, round2(debt.amount - pay));
          let bonusHtml = '';
          if (isInterestLoan && analysis.schedule && analysis.schedule.valid) {
            const sim = simulateEarlyRepayment(debt, pay, 'reduce_term');
            if (sim.valid && (sim.interestSaved > 0 || sim.monthsSaved > 0)) {
              bonusHtml = `<div class="text-accent" style="margin-top:4px;">Экономия: ~${formatMoney(sim.interestSaved)} на %${sim.monthsSaved > 0 ? ` · короче на ${formatMonthsTerm(sim.monthsSaved)}` : ''}</div>`;
            }
          }
          previewEl.innerHTML = `
            <div>Новый остаток: <strong>${formatMoney(next)}</strong></div>
            ${bonusHtml}
          `;
        }
      };

      sheet.querySelectorAll('[data-seg="pay-mode"] .seg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          mode = btn.dataset.val;
          sheet.querySelectorAll('[data-seg="pay-mode"] .seg-btn').forEach((x) => x.classList.toggle('active', x === btn));
          if (interestGroup) interestGroup.classList.toggle('hidden', mode !== 'scheduled');
          if (mode === 'early' && amountInput.value === formatMoneyInput(defaultPay)) {
            amountInput.value = '';
          } else if (mode === 'scheduled' && !amountInput.value && defaultPay) {
            amountInput.value = formatMoneyInput(defaultPay);
          }
          updatePreview();
        });
      });

      sheet.querySelector('#btn-pay-full')?.addEventListener('click', () => {
        if (isInterestLoan && mode === 'scheduled') {
          const interestVal = parseMoneyInput(interestInput?.value || '0', { allowEmpty: false });
          const safeInterest = Number.isNaN(interestVal) ? 0 : interestVal;
          amountInput.value = formatMoneyInput(round2(debt.amount + safeInterest));
        } else {
          amountInput.value = formatMoneyInput(debt.amount);
        }
        updatePreview();
      });

      amountInput.addEventListener('input', updatePreview);
      interestInput?.addEventListener('input', updatePreview);
      updatePreview();
      setTimeout(() => amountInput.focus(), 60);

      sheet.querySelector('#pay-debt-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const pay = parseMoneyInput(amountInput.value, { allowEmpty: false });
        if (Number.isNaN(pay) || pay <= 0) return showToast('Введите сумму платежа', 'error');

        let principalPart = pay;
        if (isInterestLoan && mode === 'scheduled') {
          const interestVal = parseMoneyInput(interestInput.value, { allowEmpty: false });
          if (Number.isNaN(interestVal) || interestVal < 0) return showToast('Некорректная сумма процентов', 'error');
          principalPart = Math.max(0, round2(pay - interestVal));
        }

        const next = Math.max(0, round2(debt.amount - principalPart));
        const patch = { id: debt.id, amount: next };

        // Отмечаем дату платежа (для досрочки по кредиту не сдвигаем плановый цикл в текущем месяце)
        if (!(isInterestLoan && mode === 'early')) {
          patch.last_paid_date = toIsoDate(startOfToday());
        }

        store.upsertDebt(patch);
        close();
        if (next === 0) {
          showToast('Долг полностью погашен! Можно перенести в архив.', 'success', 3500);
        } else {
          showToast(`Остаток обновлён: ${formatMoney(next)}`, 'success');
        }
      });
    },
  });
}

// ============================================================================
// Модалка «График платежей и калькулятор досрочки»
// ============================================================================

function openScheduleModal(rawDebt) {
  const debt = normalizeDebt(rawDebt);
  const sched = buildDebtSchedule(debt);
  if (!sched.valid) {
    showToast('Недостаточно данных для построения графика', 'error');
    return;
  }

  const isInstallment = debt.debt_type === 'installment';

  openModal({
    title: `График: ${debt.name}`,
    bodyHtml: `
      <div class="sched-kpis">
        <div class="kpi-box">
          <div class="kpi-label">Осталось</div>
          <div class="kpi-value num">${escapeHtml(formatMonthsTerm(sched.remainingMonths))}</div>
          <div class="kpi-sub">${sched.remainingMonths} плат.</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">Закрытие</div>
          <div class="kpi-value num">${escapeHtml(formatMonthYearRu(sched.payoffDate))}</div>
          <div class="kpi-sub">${escapeHtml(formatIsoDateRu(sched.payoffDate, { withYear: true }))}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-label">${isInstallment ? 'Ставка' : 'Переплата %'}</div>
          <div class="kpi-value num">${isInstallment ? '0%' : formatMoney(sched.totalInterest)}</div>
          <div class="kpi-sub num">Всего ${formatMoney(sched.totalPaid)}</div>
        </div>
      </div>

      ${
        !isInstallment && (debt.interest_rate || 0) > 0
          ? `<div class="early-calc-box">
              <div class="early-calc-title">Калькулятор досрочного погашения</div>
              <div class="form-row-2">
                <div class="form-group" style="margin-bottom:8px;">
                  <label class="form-label" for="early-sim-amount">Докинуть сейчас, ₽</label>
                  <input id="early-sim-amount" class="input num" type="text" inputmode="decimal" placeholder="Например, 30000">
                </div>
                <div class="form-group" style="margin-bottom:8px;">
                  <label class="form-label">Стратегия</label>
                  <div class="segmented" data-seg="early-mode">
                    <button type="button" class="seg-btn active" data-val="reduce_term">Срок</button>
                    <button type="button" class="seg-btn" data-val="reduce_payment">Платёж</button>
                  </div>
                </div>
              </div>
              <div id="early-sim-result" class="early-sim-result">Введите сумму, чтобы увидеть экономию на процентах и сокращение срока.</div>
            </div>`
          : ''
      }

      <div class="sched-table-wrap">
        <table class="sched-table num">
          <thead>
            <tr>
              <th>Дата</th>
              <th>Платёж</th>
              <th>Тело</th>
              ${isInstallment ? '' : '<th>%</th>'}
              <th>Остаток</th>
            </tr>
          </thead>
          <tbody id="sched-tbody"></tbody>
        </table>
      </div>
      <div id="sched-more-wrap" style="margin-top:10px;"></div>
    `,
    onMount(sheet) {
      const tbody = sheet.querySelector('#sched-tbody');
      const moreWrap = sheet.querySelector('#sched-more-wrap');
      const INITIAL_LIMIT = 24;
      let expanded = false;

      const renderRows = (rows) => {
        const visible = expanded ? rows : rows.slice(0, INITIAL_LIMIT);
        tbody.innerHTML = visible
          .map(
            (r) => `
          <tr>
            <td>${escapeHtml(formatIsoDateRu(r.dateIso, { withYear: true }))}</td>
            <td>${formatMoney(r.payment)}</td>
            <td>${formatMoney(r.principal)}</td>
            ${isInstallment ? '' : `<td class="text-muted">${formatMoney(r.interest)}</td>`}
            <td>${formatMoney(r.balance)}</td>
          </tr>`
          )
          .join('');

        if (!expanded && rows.length > INITIAL_LIMIT) {
          moreWrap.innerHTML = `<button type="button" class="btn btn-secondary btn-sm btn-block" id="btn-sched-all">Показать все ${rows.length} платежей</button>`;
          moreWrap.querySelector('#btn-sched-all').addEventListener('click', () => {
            expanded = true;
            renderRows(rows);
          });
        } else {
          moreWrap.innerHTML = '';
        }
      };

      renderRows(sched.rows);

      // Живой what-if калькулятор досрочки
      const simInput = sheet.querySelector('#early-sim-amount');
      const simResult = sheet.querySelector('#early-sim-result');
      if (simInput && simResult) {
        let simMode = 'reduce_term';
        const runSim = () => {
          const val = parseMoneyInput(simInput.value, { allowEmpty: true });
          if (val === null || Number.isNaN(val) || val <= 0) {
            simResult.innerHTML = 'Введите сумму, чтобы увидеть экономию на процентах и сокращение срока.';
            renderRows(sched.rows);
            return;
          }
          const sim = simulateEarlyRepayment(debt, val, simMode);
          if (!sim.valid) {
            simResult.textContent = 'Не удалось пересчитать график.';
            return;
          }
          if (sim.paidOffImmediately) {
            simResult.innerHTML = `<strong class="text-accent">Кредит закроется полностью!</strong> Экономия на процентах: <strong class="num">${formatMoney(sim.interestSaved)}</strong>.`;
            renderRows([]);
            return;
          }
          if (simMode === 'reduce_term') {
            simResult.innerHTML = `
              <div>Экономия на %: <strong class="text-accent num">${formatMoney(sim.interestSaved)}</strong></div>
              <div>Срок короче на <strong>${escapeHtml(formatMonthsTerm(sim.monthsSaved))}</strong> · закрытие ${escapeHtml(formatMonthYearRu(sim.newPayoffDate))}</div>
            `;
          } else {
            simResult.innerHTML = `
              <div>Новый платёж: <strong class="text-accent num">${formatMoney(sim.newMonthlyPayment)}</strong> (−${formatMoney(sim.monthlyPaymentDiff)}/мес)</div>
              <div>Экономия на %: <strong class="num">${formatMoney(sim.interestSaved)}</strong></div>
            `;
          }
          const updatedSched = buildDebtSchedule(debt, { extraPayment: val, extraMode: simMode });
          if (updatedSched.valid) renderRows(updatedSched.rows);
        };

        sheet.querySelectorAll('[data-seg="early-mode"] .seg-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            simMode = btn.dataset.val;
            sheet.querySelectorAll('[data-seg="early-mode"] .seg-btn').forEach((x) => x.classList.toggle('active', x === btn));
            runSim();
          });
        });

        simInput.addEventListener('input', runSim);
      }
    },
  });
}

// ============================================================================
// Модалка создания / редактирования долга (динамическая по типу)
// ============================================================================

export function openDebtModal(existing = null) {
  const isNew = !existing;
  const item = existing
    ? normalizeDebt(existing)
    : {
        name: '',
        amount: 0,
        debt_type: 'loan',
        is_mortgage: false,
        is_active: true,
        note: '',
        interest_rate: null,
        monthly_payment: null,
        payment_day: null,
        end_date: '',
        grace_end_date: '',
        credit_limit: null,
        min_payment_pct: null,
        last_paid_date: '',
      };

  const typeButtonsHtml = DEBT_TYPES.map(
    (t) => `<button type="button" class="type-chip ${item.debt_type === t ? 'active' : ''}" data-debt-type="${t}">${escapeHtml(DEBT_TYPE_LABELS[t])}</button>`
  ).join('');

  openModal({
    title: isNew ? 'Новый долг / кредит' : 'Редактировать долг',
    bodyHtml: `
      <form id="debt-form">
        <div class="form-group">
          <label class="form-label">Тип обязательства</label>
          <div class="type-chip-grid">${typeButtonsHtml}</div>
        </div>

        <div class="form-group">
          <label class="form-label" for="debt-name">Название</label>
          <input id="debt-name" class="input" type="text" required value="${escapeHtml(item.name)}" placeholder="Например, Сбербанк или Альфа 365">
        </div>

        <div class="form-group">
          <label class="form-label" for="debt-amount">Текущий остаток долга, ₽</label>
          <input id="debt-amount" class="input num" type="text" inputmode="decimal" required value="${item.amount > 0 ? escapeHtml(formatMoneyInput(item.amount)) : ''}" placeholder="0">
        </div>

        <!-- Поля для Кредита / Ипотеки -->
        <div id="fields-loan" class="debt-type-fields">
          <div class="form-row-2">
            <div class="form-group">
              <label class="form-label" for="debt-rate">Ставка, % годовых</label>
              <input id="debt-rate" class="input num" type="text" inputmode="decimal" value="${item.interest_rate !== null ? escapeHtml(formatMoneyInput(item.interest_rate)) : ''}" placeholder="Например, 19.9">
            </div>
            <div class="form-group">
              <label class="form-label" for="debt-pay-day">День платежа (1–31)</label>
              <input id="debt-pay-day" class="input num" type="number" min="1" max="31" value="${item.payment_day || ''}" placeholder="Например, 22">
            </div>
          </div>

          <div class="form-group">
            <div class="label-row">
              <label class="form-label" for="debt-monthly">Ежемесячный платёж, ₽</label>
              <button type="button" class="link-btn" id="btn-calc-annuity">Рассчитать по дате</button>
            </div>
            <input id="debt-monthly" class="input num" type="text" inputmode="decimal" value="${item.monthly_payment !== null ? escapeHtml(formatMoneyInput(item.monthly_payment)) : ''}" placeholder="Из графика банка">
          </div>

          <div class="form-group">
            <label class="form-label" for="debt-end-date">Дата окончания (необязательно)</label>
            <input id="debt-end-date" class="input num" type="date" value="${escapeHtml(item.end_date || '')}">
            <div class="helper-text">Можно указать либо платёж, либо дату окончания — система посчитает график сама.</div>
          </div>
        </div>

        <!-- Поля для Беспроцентной рассрочки -->
        <div id="fields-installment" class="debt-type-fields">
          <div class="form-row-2">
            <div class="form-group">
              <label class="form-label" for="inst-monthly">Платёж в месяц, ₽</label>
              <input id="inst-monthly" class="input num" type="text" inputmode="decimal" value="${item.monthly_payment !== null ? escapeHtml(formatMoneyInput(item.monthly_payment)) : ''}" placeholder="Например, 13301">
            </div>
            <div class="form-group">
              <label class="form-label" for="inst-pay-day">День списания (1–31)</label>
              <input id="inst-pay-day" class="input num" type="number" min="1" max="31" value="${item.payment_day || ''}" placeholder="Например, 5">
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="inst-end-date">Дата последнего платежа (необязательно)</label>
            <input id="inst-end-date" class="input num" type="date" value="${escapeHtml(item.end_date || '')}">
          </div>
        </div>

        <!-- Поля для Кредитной карты -->
        <div id="fields-card" class="debt-type-fields">
          <div class="form-row-2">
            <div class="form-group">
              <label class="form-label" for="card-grace-end">Грейс-период до</label>
              <input id="card-grace-end" class="input num" type="date" value="${escapeHtml(item.grace_end_date || '')}">
            </div>
            <div class="form-group">
              <label class="form-label" for="card-rate">Ставка после грейса, %</label>
              <input id="card-rate" class="input num" type="text" inputmode="decimal" value="${item.interest_rate !== null ? escapeHtml(formatMoneyInput(item.interest_rate)) : ''}" placeholder="Например, 34.9">
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="card-limit">Кредитный лимит, ₽ (необязательно)</label>
            <input id="card-limit" class="input num" type="text" inputmode="decimal" value="${item.credit_limit !== null ? escapeHtml(formatMoneyInput(item.credit_limit)) : ''}" placeholder="Например, 150000">
          </div>
          <div class="form-row-2">
            <div class="form-group">
              <label class="form-label" for="card-pay-day">День мин. платежа</label>
              <input id="card-pay-day" class="input num" type="number" min="1" max="31" value="${item.payment_day || ''}" placeholder="1–31">
            </div>
            <div class="form-group">
              <label class="form-label" for="card-min-pct">Мин. платёж, % от долга</label>
              <input id="card-min-pct" class="input num" type="text" inputmode="decimal" value="${item.min_payment_pct !== null ? escapeHtml(formatMoneyInput(item.min_payment_pct)) : ''}" placeholder="Например, 3">
            </div>
          </div>
        </div>

        <!-- Поля для Другого долга -->
        <div id="fields-other" class="debt-type-fields">
          <div class="form-group">
            <label class="form-label" for="other-end-date">Вернуть до (необязательно)</label>
            <input id="other-end-date" class="input num" type="date" value="${escapeHtml(item.end_date || '')}">
          </div>
        </div>

        <div id="debt-form-preview" class="debt-preview-box num hidden"></div>

        <div class="form-group">
          <label class="form-label" for="debt-note">Заметка (необязательно)</label>
          <input id="debt-note" class="input" type="text" value="${escapeHtml(item.note || '')}" placeholder="Например, договор №... или условия">
        </div>

        <div class="modal-actions">
          ${
            !isNew && item.is_active
              ? `<button type="button" class="btn btn-secondary" id="debt-archive">В архив</button>`
              : ''
          }
          ${!isNew ? `<button type="button" class="btn btn-danger" id="debt-delete">Удалить</button>` : ''}
          <button type="submit" class="btn btn-primary">Сохранить</button>
        </div>
      </form>
    `,
    onMount(sheet, close) {
      let selectedType = item.debt_type;

      const sections = {
        loan: sheet.querySelector('#fields-loan'),
        installment: sheet.querySelector('#fields-installment'),
        credit_card: sheet.querySelector('#fields-card'),
        other: sheet.querySelector('#fields-other'),
      };
      const previewBox = sheet.querySelector('#debt-form-preview');

      const readDraftFromForm = () => {
        const amount = parseMoneyInput(sheet.querySelector('#debt-amount').value, { allowEmpty: false });
        const draft = {
          ...item,
          debt_type: selectedType,
          is_mortgage: selectedType === 'mortgage',
          amount: Number.isNaN(amount) ? 0 : amount,
          interest_rate: null,
          monthly_payment: null,
          payment_day: null,
          end_date: '',
          grace_end_date: '',
          credit_limit: null,
          min_payment_pct: null,
        };

        if (selectedType === 'loan' || selectedType === 'mortgage') {
          const r = parseMoneyInput(sheet.querySelector('#debt-rate').value, { allowEmpty: true });
          const m = parseMoneyInput(sheet.querySelector('#debt-monthly').value, { allowEmpty: true });
          const d = parseInt(sheet.querySelector('#debt-pay-day').value, 10);
          draft.interest_rate = Number.isNaN(r) ? null : r;
          draft.monthly_payment = Number.isNaN(m) ? null : m;
          draft.payment_day = Number.isFinite(d) && d >= 1 ? Math.min(31, d) : null;
          draft.end_date = sheet.querySelector('#debt-end-date').value.trim();
        } else if (selectedType === 'installment') {
          const m = parseMoneyInput(sheet.querySelector('#inst-monthly').value, { allowEmpty: true });
          const d = parseInt(sheet.querySelector('#inst-pay-day').value, 10);
          draft.interest_rate = 0;
          draft.monthly_payment = Number.isNaN(m) ? null : m;
          draft.payment_day = Number.isFinite(d) && d >= 1 ? Math.min(31, d) : null;
          draft.end_date = sheet.querySelector('#inst-end-date').value.trim();
        } else if (selectedType === 'credit_card') {
          const r = parseMoneyInput(sheet.querySelector('#card-rate').value, { allowEmpty: true });
          const lim = parseMoneyInput(sheet.querySelector('#card-limit').value, { allowEmpty: true });
          const d = parseInt(sheet.querySelector('#card-pay-day').value, 10);
          const pct = parseMoneyInput(sheet.querySelector('#card-min-pct').value, { allowEmpty: true });
          draft.grace_end_date = sheet.querySelector('#card-grace-end').value.trim();
          draft.interest_rate = Number.isNaN(r) ? null : r;
          draft.credit_limit = Number.isNaN(lim) ? null : lim;
          draft.payment_day = Number.isFinite(d) && d >= 1 ? Math.min(31, d) : null;
          draft.min_payment_pct = Number.isNaN(pct) ? null : pct;
        } else {
          draft.end_date = sheet.querySelector('#other-end-date').value.trim();
        }

        return draft;
      };

      const updateFormVisibility = () => {
        sheet.querySelectorAll('[data-debt-type]').forEach((b) => {
          b.classList.toggle('active', b.dataset.debtType === selectedType);
        });
        const isLoanLike = selectedType === 'loan' || selectedType === 'mortgage';
        sections.loan.classList.toggle('hidden', !isLoanLike);
        sections.installment.classList.toggle('hidden', selectedType !== 'installment');
        sections.credit_card.classList.toggle('hidden', selectedType !== 'credit_card');
        sections.other.classList.toggle('hidden', selectedType !== 'other');
        updateFormPreview();
      };

      const updateFormPreview = () => {
        const draft = readDraftFromForm();
        if (draft.amount <= 0) {
          previewBox.classList.add('hidden');
          return;
        }

        if (selectedType === 'loan' || selectedType === 'mortgage' || selectedType === 'installment') {
          const sched = buildDebtSchedule(draft);
          if (sched.valid && sched.remainingMonths > 0) {
            const pmtText = !draft.monthly_payment ? `Платёж ~${formatMoney(sched.monthlyPayment)} · ` : '';
            const intText = selectedType !== 'installment' && sched.totalInterest > 0
              ? ` · переплата ${formatMoney(sched.totalInterest)}`
              : '';
            previewBox.innerHTML = `${pmtText}<strong>${escapeHtml(formatMonthsTerm(sched.remainingMonths))}</strong> до ${escapeHtml(formatMonthYearRu(sched.payoffDate))}${escapeHtml(intText)}`;
            previewBox.classList.remove('hidden');
            return;
          }
          if (sched.reason === 'PAYMENT_TOO_LOW') {
            previewBox.innerHTML = `<span class="text-danger">Платёж не покрывает проценты (~${formatMoney(sched.minInterestPayment)}/мес)</span>`;
            previewBox.classList.remove('hidden');
            return;
          }
        } else if (selectedType === 'credit_card') {
          const analysis = analyzeDebt(draft);
          const card = analysis.card;
          if (card && (card.graceEndDate || card.rate > 0)) {
            const parts = [];
            if (card.graceEndDate) {
              parts.push(`Грейс: ${formatDaysLeft(card.daysToGraceEnd)}`);
            }
            if (card.rate > 0) {
              parts.push(`после грейса ~${formatMoney(card.postGraceMonthlyInterest)}/мес`);
            }
            if (card.minPayment) {
              parts.push(`мин. платёж ${formatMoney(card.minPayment)}`);
            }
            previewBox.textContent = parts.join(' · ');
            previewBox.classList.remove('hidden');
            return;
          }
        }

        previewBox.classList.add('hidden');
      };

      sheet.querySelectorAll('[data-debt-type]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedType = btn.dataset.debtType;
          updateFormVisibility();
        });
      });

      sheet.querySelector('#btn-calc-annuity')?.addEventListener('click', () => {
        const draft = readDraftFromForm();
        if (draft.amount <= 0) return showToast('Сначала укажите остаток долга', 'error');
        if (!draft.end_date) return showToast('Укажите дату окончания кредита', 'error');
        const firstDate = getNextPaymentDate(draft) || startOfToday();
        const months = calcRemainingMonthsToDate(firstDate, draft.end_date);
        if (!months) return showToast('Некорректная дата окончания', 'error');
        const pmt = calcAnnuityPayment(draft.amount, draft.interest_rate || 0, months);
        sheet.querySelector('#debt-monthly').value = formatMoneyInput(pmt);
        updateFormPreview();
        showToast(`Расчётный платёж: ${formatMoney(pmt)} (${months} мес.)`, 'success');
      });

      sheet.querySelectorAll('input').forEach((inp) => {
        inp.addEventListener('input', updateFormPreview);
        inp.addEventListener('change', updateFormPreview);
      });

      updateFormVisibility();
      if (isNew) setTimeout(() => sheet.querySelector('#debt-name')?.focus(), 60);

      sheet.querySelector('#debt-archive')?.addEventListener('click', () => {
        store.upsertDebt({ id: item.id, is_active: false, amount: 0 });
        close();
        showToast('Долг перенесён в архив', 'success');
      });

      sheet.querySelector('#debt-delete')?.addEventListener('click', async () => {
        if (await telegramConfirm(`Удалить долг «${item.name}» навсегда?`)) {
          store.deleteDebt(item.id);
          close();
          showToast('Удалено');
        }
      });

      sheet.querySelector('#debt-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const nameVal = sheet.querySelector('#debt-name').value.trim();
        const amountVal = parseMoneyInput(sheet.querySelector('#debt-amount').value, { allowEmpty: false });
        const noteVal = sheet.querySelector('#debt-note').value.trim();

        if (!nameVal) return showToast('Введите название', 'error');
        if (Number.isNaN(amountVal)) return showToast('Некорректная сумма', 'error');

        const draft = readDraftFromForm();
        store.upsertDebt({
          id: item.id,
          name: nameVal,
          amount: amountVal,
          debt_type: selectedType,
          is_mortgage: selectedType === 'mortgage',
          is_active: item.is_active,
          note: noteVal,
          interest_rate: draft.interest_rate,
          monthly_payment: draft.monthly_payment,
          payment_day: draft.payment_day,
          end_date: draft.end_date,
          grace_end_date: draft.grace_end_date,
          credit_limit: draft.credit_limit,
          min_payment_pct: draft.min_payment_pct,
        });
        close();
      });
    },
  });
}

/**
 * Вкладка «Долги»: единый список долгов и кредитов, итоги и быстрое погашение.
 */

import {
  calcDebtsSummary,
  escapeHtml,
  formatMoney,
  formatMoneyInput,
  formatShortDate,
  parseMoneyInput,
  round2,
} from './calc.js';
import { openModal, showToast } from './modal.js';
import { store } from './store.js';

export function renderDebtsTab(container, state) {
  const summary = calcDebtsSummary(state.debts);

  const heroHtml = `
    <section class="hero-card">
      <div class="hero-label">Всего долгов и кредитов</div>
      <div class="hero-amount num">${formatMoney(summary.total)}</div>
      ${
        summary.hasMortgage
          ? `<div class="hero-split">
              <div>
                <div class="hero-sub-label">Без ипотеки</div>
                <div class="hero-sub-val num">${formatMoney(summary.withoutMortgage)}</div>
              </div>
              <div>
                <div class="hero-sub-label">Ипотека</div>
                <div class="hero-sub-val num">${formatMoney(summary.mortgage)}</div>
              </div>
            </div>`
          : ''
      }
    </section>
  `;

  const activeHtml = summary.active.length
    ? summary.active
        .map(
          (debt) => `
        <article class="card debt-card">
          <div class="debt-top">
            <div>
              <div class="debt-name">
                <span>${escapeHtml(debt.name)}</span>
                ${debt.is_mortgage ? `<span class="period-badge p1" style="padding:1px 7px;font-size:11px;">Ипотека</span>` : ''}
              </div>
              <div class="item-meta">
                ${debt.updated_at ? `<span>Обновлено ${escapeHtml(formatShortDate(debt.updated_at))}</span>` : ''}
                ${debt.note ? `<span>· ${escapeHtml(debt.note)}</span>` : ''}
              </div>
            </div>
            <div class="debt-amount num">${formatMoney(debt.amount)}</div>
          </div>
          <div class="debt-actions">
            <button type="button" class="btn btn-primary btn-sm" style="flex:1;" data-pay-debt="${escapeHtml(debt.id)}">Внести платёж</button>
            <button type="button" class="btn btn-secondary btn-sm" data-edit-debt="${escapeHtml(debt.id)}">Изменить</button>
          </div>
        </article>`
        )
        .join('')
    : `<div class="card empty-state">Активных долгов нет. Нажмите <strong>+</strong>, чтобы добавить.</div>`;

  const archivedHtml = summary.archived.length
    ? `
      <section class="card">
        <div class="divider-label">
          <span>Закрытые долги (${summary.archived.length})</span>
        </div>
        <div class="item-list">
          ${summary.archived
            .map(
              (debt) => `
            <div class="item-row is-paid">
              <button type="button" class="item-main" data-edit-debt="${escapeHtml(debt.id)}">
                <div class="item-title">${escapeHtml(debt.name)}</div>
                <div class="item-meta"><span>В архиве</span></div>
              </button>
              <button type="button" class="btn btn-secondary btn-sm" data-restore-debt="${escapeHtml(debt.id)}">Вернуть</button>
            </div>`
            )
            .join('')}
        </div>
      </section>`
    : '';

  container.innerHTML = `${heroHtml}${activeHtml}${archivedHtml}`;

  container.querySelectorAll('[data-pay-debt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const debt = state.debts.find((d) => d.id === btn.dataset.payDebt);
      if (debt) openPayDebtModal(debt);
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

function openPayDebtModal(debt) {
  openModal({
    title: `Погашение: ${debt.name}`,
    bodyHtml: `
      <form id="pay-debt-form">
        <div class="form-group">
          <label class="form-label">Текущий остаток</label>
          <div class="num" style="font-size:20px;font-weight:800;">${formatMoney(debt.amount)}</div>
        </div>
        <div class="form-group">
          <label class="form-label" for="pay-amount">Сумма платежа, ₽</label>
          <input id="pay-amount" class="input num" type="text" inputmode="decimal" required placeholder="Например, 15000">
          <div id="pay-preview" class="helper-text num">Новый остаток: ${formatMoney(debt.amount)}</div>
        </div>
        <div class="modal-actions">
          <button type="submit" class="btn btn-primary">Обновить остаток</button>
        </div>
      </form>
    `,
    onMount(sheet, close) {
      const input = sheet.querySelector('#pay-amount');
      const preview = sheet.querySelector('#pay-preview');
      setTimeout(() => input.focus(), 60);

      input.addEventListener('input', () => {
        const pay = parseMoneyInput(input.value, { allowEmpty: false });
        if (Number.isNaN(pay)) {
          preview.textContent = 'Введите число';
          return;
        }
        const next = Math.max(0, round2(debt.amount - pay));
        preview.textContent = `Новый остаток: ${formatMoney(next)}`;
      });

      sheet.querySelector('#pay-debt-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const pay = parseMoneyInput(input.value, { allowEmpty: false });
        if (Number.isNaN(pay) || pay <= 0) return showToast('Введите сумму платежа', 'error');
        const next = Math.max(0, round2(debt.amount - pay));
        store.upsertDebt({ id: debt.id, amount: next });
        close();
        showToast(`Остаток обновлён: ${formatMoney(next)}`, 'success');
      });
    },
  });
}

export function openDebtModal(existing = null) {
  const isNew = !existing;
  const item = existing || {
    name: '',
    amount: 0,
    is_mortgage: false,
    is_active: true,
    note: '',
  };

  openModal({
    title: isNew ? 'Новый долг / кредит' : 'Редактировать долг',
    bodyHtml: `
      <form id="debt-form">
        <div class="form-group">
          <label class="form-label" for="debt-name">Название</label>
          <input id="debt-name" class="input" type="text" required value="${escapeHtml(item.name)}" placeholder="Например, Совкомбанк">
        </div>
        <div class="form-group">
          <label class="form-label" for="debt-amount">Текущий остаток, ₽</label>
          <input id="debt-amount" class="input num" type="text" inputmode="decimal" required value="${item.amount > 0 ? escapeHtml(formatMoneyInput(item.amount)) : ''}" placeholder="0">
        </div>
        <div class="form-group">
          <label class="checkbox-row">
            <input type="checkbox" id="debt-mortgage" ${item.is_mortgage ? 'checked' : ''}>
            <span>Это ипотека (показывать отдельный итог без ипотеки)</span>
          </label>
        </div>
        <div class="form-group">
          <label class="form-label" for="debt-note">Заметка (необязательно)</label>
          <input id="debt-note" class="input" type="text" value="${escapeHtml(item.note || '')}" placeholder="Например, лимит 300 000 ₽">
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
      if (isNew) setTimeout(() => sheet.querySelector('#debt-name')?.focus(), 60);

      sheet.querySelector('#debt-archive')?.addEventListener('click', () => {
        store.upsertDebt({ id: item.id, is_active: false, amount: 0 });
        close();
        showToast('Долг перенесён в архив', 'success');
      });

      sheet.querySelector('#debt-delete')?.addEventListener('click', () => {
        if (confirm(`Удалить долг «${item.name}» навсегда?`)) {
          store.deleteDebt(item.id);
          close();
          showToast('Удалено');
        }
      });

      sheet.querySelector('#debt-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const nameVal = sheet.querySelector('#debt-name').value.trim();
        const amountVal = parseMoneyInput(sheet.querySelector('#debt-amount').value, { allowEmpty: false });
        const isMortgage = sheet.querySelector('#debt-mortgage').checked;
        const noteVal = sheet.querySelector('#debt-note').value.trim();

        if (!nameVal) return showToast('Введите название', 'error');
        if (Number.isNaN(amountVal)) return showToast('Некорректная сумма', 'error');

        store.upsertDebt({
          id: item.id,
          name: nameVal,
          amount: amountVal,
          is_mortgage: isMortgage,
          is_active: item.is_active,
          note: noteVal,
        });
        close();
      });
    },
  });
}

/**
 * Чистые расчёты, форматирование и утилиты (без зависимостей от DOM).
 */

const MONTHS_RU = [
  'январь', 'февраль', 'март', 'апрель', 'май', 'июнь',
  'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь',
];

const MONTHS_SHORT_RU = [
  'янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
];

export const STATUS_ORDER = ['pending', 'reserved', 'paid'];

export const STATUS_LABELS = {
  pending: 'Не оплачено',
  reserved: 'Отложил',
  paid: 'Оплачено',
};

export const PERIOD_LABELS = {
  '5-20': '5–20',
  '20-5': '20–5',
  draft: 'Черновик',
};

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function sumBy(items, getter) {
  let total = 0;
  for (const item of items) {
    total += Number(getter(item)) || 0;
  }
  return round2(total);
}

/**
 * Расчёт показателей для периода ('5-20' или '20-5').
 */
export function calcPeriod(regular, extra, period) {
  const periodReg = regular.filter((r) => r.period === period);
  const salaries = periodReg.filter((r) => r.kind === 'salary');
  const expenses = periodReg.filter((r) => r.kind === 'expense');

  const salaryTotal = sumBy(salaries, (r) => r.amount);
  const regularTotal = sumBy(expenses, (r) => r.amount);
  const afterRegular = round2(salaryTotal - regularTotal);

  const periodExtra = extra.filter((e) => e.period === period);
  const extraWithAmount = periodExtra.filter((e) => e.amount !== null && e.amount !== '');
  const extraExpense = sumBy(
    extraWithAmount.filter((e) => e.kind === 'expense'),
    (e) => e.amount
  );
  const extraIncome = sumBy(
    extraWithAmount.filter((e) => e.kind === 'income'),
    (e) => e.amount
  );
  const afterExtra = round2(afterRegular - extraExpense + extraIncome);

  const paidCount = expenses.filter((r) => r.status === 'paid').length;
  const reservedCount = expenses.filter((r) => r.status === 'reserved').length;
  const pendingCount = expenses.filter((r) => r.status === 'pending').length;
  const unpaidAmount = sumBy(
    expenses.filter((r) => r.status !== 'paid'),
    (r) => r.amount
  );

  return {
    period,
    salaries,
    expenses,
    salaryTotal,
    regularTotal,
    afterRegular,
    extraCount: periodExtra.length,
    extraExpense,
    extraIncome,
    afterExtra,
    totalCount: expenses.length,
    paidCount,
    reservedCount,
    pendingCount,
    unpaidAmount,
  };
}

/**
 * Сводка по активным долгам и кредитам.
 */
export function calcDebtsSummary(debts) {
  const active = debts.filter((d) => d.is_active);
  const archived = debts.filter((d) => !d.is_active);
  const total = sumBy(active, (d) => d.amount);
  const mortgage = sumBy(active.filter((d) => d.is_mortgage), (d) => d.amount);
  const withoutMortgage = round2(total - mortgage);

  return {
    active,
    archived,
    total,
    mortgage,
    withoutMortgage,
    hasMortgage: active.some((d) => d.is_mortgage),
  };
}

/**
 * Парсинг пользовательского ввода суммы (поддерживает пробелы и запятую).
 * Возвращает неотрицательное число или null, если строка пустая; NaN если невалидно.
 */
export function parseMoneyInput(raw, { allowEmpty = false } = {}) {
  const str = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!str) return allowEmpty ? null : 0;

  const normalized = str.replace(/\s+/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    const num = Number(normalized);
    if (!Number.isFinite(num) || num < 0) return Number.NaN;
    return round2(num);
  }
  return round2(parseFloat(normalized));
}

export function nextStatus(current) {
  const idx = STATUS_ORDER.indexOf(current);
  return STATUS_ORDER[(idx + 1) % STATUS_ORDER.length];
}

export function formatMoney(amount, { showSign = false } = {}) {
  const n = round2(amount);
  const abs = Math.abs(n);
  const hasCents = Math.round(abs * 100) % 100 !== 0;
  const formatted = new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(abs);

  const prefix = n < 0 ? '−' : (showSign && n > 0 ? '+' : '');
  return `${prefix}${formatted} ₽`;
}

export function formatMoneyInput(amount) {
  if (amount === null || amount === undefined || amount === '') return '';
  const n = round2(amount);
  return String(n);
}

export function formatMonthLabel(monthStr, { short = true } = {}) {
  if (!monthStr || !/^\d{4}-\d{2}$/.test(monthStr)) return monthStr || '';
  const [y, m] = monthStr.split('-');
  const idx = parseInt(m, 10) - 1;
  const name = (short ? MONTHS_SHORT_RU : MONTHS_RU)[idx] || m;
  return `${name} ${y}`;
}

export function shiftMonth(monthStr, delta) {
  const [y0, m0] = monthStr.split('-').map((x) => parseInt(x, 10));
  const d = new Date(Date.UTC(y0, m0 - 1 + delta, 1));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getCurrentMonth() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function guessDefaultPeriod(date = new Date()) {
  const day = date.getDate();
  return day >= 5 && day <= 19 ? '5-20' : '20-5';
}

export function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function escapeHtml(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function generateUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

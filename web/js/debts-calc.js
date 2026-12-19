/**
 * Расширенная финансовая математика для модуля «Долги и кредиты»:
 * - Аннуитетные графики платежей для кредитов и ипотеки
 * - Графики беспроцентных рассрочек (0%)
 * - Контроль грейс-периода и утилизации по кредитным картам
 * - Ближайший платёж, ежемесячная нагрузка, потери на процентах
 * - Симуляция досрочного погашения (уменьшение срока / уменьшение платежа)
 * - Умная приоритезация погашения (Умный приоритет / Лавина / Снежный ком / По дате)
 */

import { round2, sumBy } from './calc.js';

export const DEBT_TYPES = ['loan', 'mortgage', 'installment', 'credit_card', 'other'];

export const DEBT_TYPE_LABELS = {
  loan: 'Кредит',
  mortgage: 'Ипотека',
  installment: 'Рассрочка 0%',
  credit_card: 'Кредитная карта',
  other: 'Другой долг',
};

export const DEBT_SORT_MODES = [
  { id: 'smart', label: 'Приоритет' },
  { id: 'date', label: 'По дате' },
  { id: 'avalanche', label: 'По ставке %' },
  { id: 'snowball', label: 'Снежный ком' },
];

const MONTHS_SHORT_RU = [
  'янв', 'фев', 'мар', 'апр', 'май', 'июн',
  'июл', 'авг', 'сен', 'окт', 'ноя', 'дек',
];

const MAX_SCHEDULE_MONTHS = 480; // 40 лет

// ============================================================================
// Утилиты дат (локальный календарь без смещения TZ)
// ============================================================================

export function startOfToday(refDate = new Date()) {
  return new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
}

export function toIsoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseIsoDate(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10) - 1;
  const d = parseInt(m[3], 10);
  const dt = new Date(y, mo, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo || dt.getDate() !== d) return null;
  return dt;
}

export function diffDays(fromDate, toDate) {
  const a = Date.UTC(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
  const b = Date.UTC(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
  return Math.round((b - a) / 86400000);
}

export function clampDayOfMonth(year, monthIndex, targetDay) {
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  const day = Math.max(1, Math.min(targetDay, lastDay));
  return new Date(year, monthIndex, day);
}

export function addMonthsClamped(year, monthIndex, deltaMonths, targetDay) {
  const totalMonths = year * 12 + monthIndex + deltaMonths;
  const y = Math.floor(totalMonths / 12);
  const m = ((totalMonths % 12) + 12) % 12;
  return clampDayOfMonth(y, m, targetDay);
}

export function formatIsoDateRu(iso, { withYear = false } = {}) {
  const dt = parseIsoDate(iso);
  if (!dt) return '';
  const day = dt.getDate();
  const mon = MONTHS_SHORT_RU[dt.getMonth()];
  if (!withYear) return `${day} ${mon}`;
  return `${day} ${mon} ${dt.getFullYear()}`;
}

export function formatMonthYearRu(iso) {
  const dt = parseIsoDate(iso);
  if (!dt) return '';
  return `${MONTHS_SHORT_RU[dt.getMonth()]} ${dt.getFullYear()}`;
}

export function formatDaysLeft(days) {
  if (days === null || days === undefined) return '';
  if (days < 0) {
    const abs = Math.abs(days);
    return `просрочено ${abs} ${pluralRu(abs, 'дн.', 'дн.', 'дн.')}`;
  }
  if (days === 0) return 'сегодня';
  if (days === 1) return 'завтра';
  return `через ${days} ${pluralRu(days, 'день', 'дня', 'дней')}`;
}

export function formatMonthsTerm(months) {
  if (!months || months <= 0) return '0 мес.';
  const y = Math.floor(months / 12);
  const m = months % 12;
  if (y === 0) return `${m} мес.`;
  if (m === 0) return `${y} ${pluralRu(y, 'год', 'года', 'лет')}`;
  return `${y} г. ${m} мес.`;
}

export function formatPercent(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '';
  const n = round2(Number(val));
  const str = Number.isInteger(n) ? String(n) : String(n).replace('.', ',');
  return `${str}%`;
}

function pluralRu(n, one, few, many) {
  const abs = Math.abs(n) % 100;
  const n1 = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (n1 > 1 && n1 < 5) return few;
  if (n1 === 1) return one;
  return many;
}

// ============================================================================
// Нормализация долга
// ============================================================================

export function normalizeDebt(raw) {
  const isMortgageFlag = Boolean(raw.is_mortgage);
  let debtType = raw.debt_type;
  if (!DEBT_TYPES.includes(debtType)) {
    if (isMortgageFlag) debtType = 'mortgage';
    else if (raw.interest_rate !== null && raw.interest_rate !== undefined && Number(raw.interest_rate) > 0) debtType = 'loan';
    else debtType = 'other';
  }

  const toOptNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? round2(n) : null;
  };

  const toOptDay = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = parseInt(String(v), 10);
    return Number.isFinite(n) && n >= 1 ? Math.min(31, n) : null;
  };

  return {
    ...raw,
    amount: round2(Math.max(0, Number(raw.amount) || 0)),
    debt_type: debtType,
    is_mortgage: debtType === 'mortgage',
    interest_rate: debtType === 'installment' ? 0 : toOptNum(raw.interest_rate),
    monthly_payment: toOptNum(raw.monthly_payment),
    payment_day: toOptDay(raw.payment_day),
    end_date: typeof raw.end_date === 'string' ? raw.end_date.trim() : '',
    grace_end_date: typeof raw.grace_end_date === 'string' ? raw.grace_end_date.trim() : '',
    credit_limit: toOptNum(raw.credit_limit),
    min_payment_pct: toOptNum(raw.min_payment_pct),
    last_paid_date: typeof raw.last_paid_date === 'string' ? raw.last_paid_date.trim() : '',
  };
}

// ============================================================================
// Базовые кредитные формулы
// ============================================================================

/**
 * Ежемесячный аннуитетный платёж (для 0% — простое деление).
 */
export function calcAnnuityPayment(principal, annualRatePct, months) {
  const p = Number(principal) || 0;
  const n = Math.max(0, Math.round(Number(months) || 0));
  if (p <= 0 || n <= 0) return 0;
  const rate = Math.max(0, Number(annualRatePct) || 0);
  if (rate === 0) return round2(p / n);
  const r = rate / 100 / 12;
  const factor = Math.pow(1 + r, n);
  return round2((p * r * factor) / (factor - 1));
}

/**
 * Сколько полных/неполных ежемесячных платежей осталось от startDate до endDate.
 */
export function calcRemainingMonthsToDate(startDate, endDateIso) {
  const endDt = parseIsoDate(endDateIso);
  if (!endDt) return null;
  if (endDt <= startDate) return 1;
  const monthsDiff =
    (endDt.getFullYear() - startDate.getFullYear()) * 12 +
    (endDt.getMonth() - startDate.getMonth());
  // Если в финальном месяце день закрытия >= дня старта, включаем его как отдельный платёж
  const count = monthsDiff + (endDt.getDate() >= startDate.getDate() ? 1 : 0);
  return Math.max(1, count);
}

/**
 * Вычисляет дату ближайшего планового платежа с учётом payment_day и last_paid_date.
 */
export function getNextPaymentDate(debt, today = startOfToday()) {
  const d = normalizeDebt(debt);
  const endDt = parseIsoDate(d.end_date);

  if (d.payment_day) {
    const y = today.getFullYear();
    const m = today.getMonth();
    const thisMonthDue = clampDayOfMonth(y, m, d.payment_day);
    const lastPaid = parseIsoDate(d.last_paid_date);

    let paidForThisCycle = false;
    if (lastPaid) {
      // Если платили в пределах 14 дней до или после даты платежа этого месяца — цикл закрыт
      const deltaFromDue = diffDays(thisMonthDue, lastPaid);
      if (deltaFromDue >= -14 && deltaFromDue <= 20) {
        paidForThisCycle = true;
      }
    }

    let nextDt;
    if (thisMonthDue >= today && !paidForThisCycle) {
      nextDt = thisMonthDue;
    } else {
      nextDt = addMonthsClamped(y, m, 1, d.payment_day);
    }

    return nextDt;
  }

  if (endDt && endDt >= today) {
    return endDt;
  }

  return null;
}

// ============================================================================
// Построение графика платежей (кредит, ипотека, рассрочка)
// ============================================================================

export function buildDebtSchedule(rawDebt, { today = startOfToday(), extraPayment = 0, extraMode = 'reduce_term' } = {}) {
  const debt = normalizeDebt(rawDebt);
  const type = debt.debt_type;

  if (type !== 'loan' && type !== 'mortgage' && type !== 'installment') {
    return { supported: false, valid: false, reason: 'UNSUPPORTED_TYPE', rows: [] };
  }

  if (debt.amount <= 0) {
    return {
      supported: true,
      valid: true,
      rows: [],
      remainingMonths: 0,
      totalPaid: 0,
      totalInterest: 0,
      monthlyPayment: 0,
      payoffDate: '',
      nextPayment: null,
      monthlyInterestNow: 0,
    };
  }

  const rate = type === 'installment' ? 0 : (debt.interest_rate || 0);
  const r = rate / 100 / 12;
  const firstDate = getNextPaymentDate(debt, today) || addMonthsClamped(today.getFullYear(), today.getMonth(), 1, today.getDate());
  const anchorDay = debt.payment_day || (parseIsoDate(debt.end_date)?.getDate()) || firstDate.getDate();

  // Определяем базовый платёж и/или базовое число месяцев
  let basePayment = debt.monthly_payment && debt.monthly_payment > 0 ? debt.monthly_payment : null;
  let inferredMonths = null;

  if (!basePayment && debt.end_date) {
    inferredMonths = calcRemainingMonthsToDate(firstDate, debt.end_date);
    if (inferredMonths) {
      basePayment = calcAnnuityPayment(debt.amount, rate, inferredMonths);
    }
  }

  if (!basePayment || basePayment <= 0) {
    return {
      supported: true,
      valid: false,
      reason: 'MISSING_PAYMENT_OR_END_DATE',
      rows: [],
      monthlyInterestNow: round2(debt.amount * r),
    };
  }

  // Если досрочка в режиме «уменьшить платёж» — сначала узнаём текущий оставшийся срок
  let balance = Math.max(0, round2(debt.amount - Math.max(0, extraPayment)));
  let pmt = basePayment;

  if (extraPayment > 0 && balance > 0 && extraMode === 'reduce_payment') {
    const baseSched = buildDebtSchedule(debt, { today, extraPayment: 0 });
    const term = (baseSched.valid && baseSched.remainingMonths > 0)
      ? baseSched.remainingMonths
      : (inferredMonths || 12);
    pmt = calcAnnuityPayment(balance, rate, term);
  }

  if (balance === 0) {
    return {
      supported: true,
      valid: true,
      rows: [],
      remainingMonths: 0,
      totalPaid: 0,
      totalInterest: 0,
      monthlyPayment: 0,
      payoffDate: toIsoDate(today),
      nextPayment: null,
      monthlyInterestNow: 0,
    };
  }

  // Проверка покрытия процентов
  const firstMonthInterest = rate > 0 ? round2(balance * r) : 0;
  if (rate > 0 && pmt <= firstMonthInterest + 0.01) {
    return {
      supported: true,
      valid: false,
      reason: 'PAYMENT_TOO_LOW',
      minInterestPayment: firstMonthInterest,
      monthlyInterestNow: firstMonthInterest,
      monthlyPayment: pmt,
      rows: [],
    };
  }

  const rows = [];
  let totalPaid = 0;
  let totalInterest = 0;
  const startYear = firstDate.getFullYear();
  const startMonth = firstDate.getMonth();

  for (let i = 0; i < MAX_SCHEDULE_MONTHS && balance > 0.005; i++) {
    const payDate = i === 0 ? firstDate : addMonthsClamped(startYear, startMonth, i, anchorDay);
    const interest = rate > 0 ? round2(balance * r) : 0;

    let payment;
    let principal;
    if (balance + interest <= pmt + 0.05) {
      principal = balance;
      payment = round2(principal + interest);
      balance = 0;
    } else {
      payment = pmt;
      principal = round2(payment - interest);
      balance = round2(balance - principal);
    }

    totalPaid = round2(totalPaid + payment);
    totalInterest = round2(totalInterest + interest);

    rows.push({
      index: i + 1,
      dateIso: toIsoDate(payDate),
      payment,
      principal,
      interest,
      balance,
    });
  }

  return {
    supported: true,
    valid: true,
    truncated: balance > 0.005,
    rows,
    remainingMonths: rows.length,
    totalPaid,
    totalInterest,
    monthlyPayment: pmt,
    payoffDate: rows.length ? rows[rows.length - 1].dateIso : '',
    nextPayment: rows[0] || null,
    monthlyInterestNow: round2(debt.amount * r),
  };
}

/**
 * Симуляция разового досрочного погашения (what-if калькулятор).
 */
export function simulateEarlyRepayment(rawDebt, extraAmount, mode = 'reduce_term', today = startOfToday()) {
  const extra = round2(Math.max(0, Number(extraAmount) || 0));
  const base = buildDebtSchedule(rawDebt, { today, extraPayment: 0 });
  if (!base.valid) return { valid: false, reason: base.reason };

  const after = buildDebtSchedule(rawDebt, { today, extraPayment: extra, extraMode: mode });
  if (!after.valid) return { valid: false, reason: after.reason };

  return {
    valid: true,
    mode,
    extraAmount: extra,
    baseMonths: base.remainingMonths,
    newMonths: after.remainingMonths,
    monthsSaved: Math.max(0, base.remainingMonths - after.remainingMonths),
    baseInterest: base.totalInterest,
    newInterest: after.totalInterest,
    interestSaved: Math.max(0, round2(base.totalInterest - after.totalInterest)),
    baseMonthlyPayment: base.monthlyPayment,
    newMonthlyPayment: after.monthlyPayment,
    monthlyPaymentDiff: Math.max(0, round2(base.monthlyPayment - after.monthlyPayment)),
    newPayoffDate: after.payoffDate,
    paidOffImmediately: after.remainingMonths === 0,
  };
}

// ============================================================================
// Аналитика по кредитным картам и всем видам долгов
// ============================================================================

export function analyzeCreditCard(debt, today = startOfToday()) {
  const rate = debt.interest_rate || 0;
  const creditLimit = debt.credit_limit && debt.credit_limit > 0 ? debt.credit_limit : null;
  const utilizationPct = creditLimit ? Math.min(999, Math.round((debt.amount / creditLimit) * 100)) : null;
  const availableLimit = creditLimit ? Math.max(0, round2(creditLimit - debt.amount)) : null;

  const postGraceMonthlyInterest = rate > 0 ? round2((debt.amount * rate) / 100 / 12) : 0;

  let graceStatus = 'none'; // 'active' | 'soon' | 'critical' | 'expired' | 'none'
  let daysToGraceEnd = null;
  let savePerMonth = null;
  let monthlyInterestNow = 0;

  const graceDt = parseIsoDate(debt.grace_end_date);
  if (graceDt && debt.amount > 0) {
    daysToGraceEnd = diffDays(today, graceDt);
    if (daysToGraceEnd < 0) {
      graceStatus = 'expired';
      monthlyInterestNow = postGraceMonthlyInterest;
    } else if (daysToGraceEnd <= 14) {
      graceStatus = 'critical';
      savePerMonth = debt.amount;
    } else if (daysToGraceEnd <= 45) {
      graceStatus = 'soon';
      const months = Math.max(1, Math.ceil(daysToGraceEnd / 30));
      savePerMonth = round2(debt.amount / months);
    } else {
      graceStatus = 'active';
      const months = Math.max(1, Math.ceil(daysToGraceEnd / 30));
      savePerMonth = round2(debt.amount / months);
    }
  } else if (debt.amount > 0 && rate > 0) {
    // Без даты грейса считаем, что карта уже под процентами
    graceStatus = 'none';
    monthlyInterestNow = postGraceMonthlyInterest;
  }

  let minPayment = null;
  if (debt.amount > 0) {
    if (debt.monthly_payment && debt.monthly_payment > 0) {
      minPayment = Math.min(debt.amount, debt.monthly_payment);
    } else if (debt.min_payment_pct && debt.min_payment_pct > 0) {
      minPayment = Math.min(debt.amount, round2((debt.amount * debt.min_payment_pct) / 100));
    }
  }

  const nextPayDt = debt.payment_day ? getNextPaymentDate(debt, today) : null;

  return {
    creditLimit,
    utilizationPct,
    availableLimit,
    rate,
    graceEndDate: debt.grace_end_date || '',
    graceStatus,
    daysToGraceEnd,
    savePerMonth,
    minPayment,
    nextPaymentDate: nextPayDt ? toIsoDate(nextPayDt) : '',
    daysUntilPayment: nextPayDt ? diffDays(today, nextPayDt) : null,
    monthlyInterestNow,
    postGraceMonthlyInterest,
  };
}

/**
 * Полный анализ одного долга + расчёт приоритета погашения.
 */
export function analyzeDebt(rawDebt, today = startOfToday()) {
  const debt = normalizeDebt(rawDebt);
  const type = debt.debt_type;
  const typeLabel = DEBT_TYPE_LABELS[type] || 'Долг';

  let schedule = null;
  let card = null;

  let effectiveRate = 0;
  let headlineRate = debt.interest_rate;
  let monthlyInterestNow = 0;
  let monthlyLoad = 0;

  let nextPaymentDate = '';
  let daysUntilPayment = null;
  let nextPaymentAmount = null;
  let nextPrincipal = null;
  let nextInterest = null;

  if (type === 'loan' || type === 'mortgage' || type === 'installment') {
    schedule = buildDebtSchedule(debt, { today });
    effectiveRate = type === 'installment' ? 0 : (debt.interest_rate || 0);
    headlineRate = effectiveRate;
    monthlyInterestNow = schedule.monthlyInterestNow || 0;

    if (schedule.valid && schedule.nextPayment) {
      nextPaymentDate = schedule.nextPayment.dateIso;
      daysUntilPayment = diffDays(today, parseIsoDate(nextPaymentDate));
      nextPaymentAmount = schedule.nextPayment.payment;
      nextPrincipal = schedule.nextPayment.principal;
      nextInterest = schedule.nextPayment.interest;
      monthlyLoad = schedule.monthlyPayment;
    } else {
      const dt = getNextPaymentDate(debt, today);
      if (dt) {
        nextPaymentDate = toIsoDate(dt);
        daysUntilPayment = diffDays(today, dt);
      }
      if (debt.monthly_payment && debt.monthly_payment > 0 && debt.amount > 0) {
        monthlyLoad = Math.min(debt.amount, debt.monthly_payment);
        nextPaymentAmount = monthlyLoad;
      }
    }
  } else if (type === 'credit_card') {
    card = analyzeCreditCard(debt, today);
    effectiveRate = (card.graceStatus === 'expired' || card.graceStatus === 'none') ? card.rate : 0;
    headlineRate = card.rate;
    monthlyInterestNow = card.monthlyInterestNow;
    monthlyLoad = card.minPayment || 0;
    nextPaymentDate = card.nextPaymentDate;
    daysUntilPayment = card.daysUntilPayment;
    nextPaymentAmount = card.minPayment;
  } else {
    // other
    const dt = getNextPaymentDate(debt, today);
    if (dt) {
      nextPaymentDate = toIsoDate(dt);
      daysUntilPayment = diffDays(today, dt);
    }
    if (debt.monthly_payment && debt.monthly_payment > 0 && debt.amount > 0) {
      monthlyLoad = Math.min(debt.amount, debt.monthly_payment);
      nextPaymentAmount = monthlyLoad;
    }
  }

  // Ближайший дедлайн (для сортировки «По дате» и сводки): у кредитки учитываем и конец грейса, и мин. платёж
  let nearestDeadlineIso = nextPaymentDate;
  let nearestDeadlineDays = daysUntilPayment;
  let nearestDeadlineKind = nextPaymentDate ? 'payment' : null;
  let nearestDeadlineAmount = nextPaymentAmount;

  if (type === 'credit_card' && card && card.graceEndDate && debt.amount > 0) {
    if (nearestDeadlineDays === null || card.daysToGraceEnd <= nearestDeadlineDays) {
      nearestDeadlineIso = card.graceEndDate;
      nearestDeadlineDays = card.daysToGraceEnd;
      nearestDeadlineKind = 'grace';
      nearestDeadlineAmount = debt.amount;
    }
  }

  // Расчёт умного приоритета погашения
  const priority = calcDebtPriority(debt, { effectiveRate, monthlyInterestNow, card, nearestDeadlineDays });

  return {
    debt,
    type,
    typeLabel,
    effectiveRate,
    headlineRate,
    monthlyInterestNow,
    monthlyLoad,
    nextPaymentDate,
    daysUntilPayment,
    nextPaymentAmount,
    nextPrincipal,
    nextInterest,
    nearestDeadlineIso,
    nearestDeadlineDays,
    nearestDeadlineKind,
    nearestDeadlineAmount,
    schedule,
    card,
    priorityScore: priority.score,
    priorityLevel: priority.level, // 'critical' | 'high' | 'medium' | 'low' | 'none'
    priorityReason: priority.reason,
  };
}

function calcDebtPriority(debt, { effectiveRate, monthlyInterestNow, card, nearestDeadlineDays }) {
  if (debt.amount <= 0) {
    return { score: 0, level: 'none', reason: 'Остаток погашен' };
  }

  const type = debt.debt_type;

  if (type === 'credit_card' && card) {
    if (card.graceStatus === 'expired') {
      return {
        score: 950 + (card.rate || 0),
        level: 'critical',
        reason: card.rate > 0
          ? `Грейс истёк — начисляется ${formatPercent(card.rate)}`
          : 'Грейс-период истёк',
      };
    }
    if (card.graceStatus === 'critical') {
      return {
        score: 900 + (14 - Math.max(0, card.daysToGraceEnd)) + (card.rate || 0) * 0.2,
        level: 'critical',
        reason: `Закрыть грейс за ${card.daysToGraceEnd} дн.${card.rate > 0 ? `, иначе ${formatPercent(card.rate)}` : ''}`,
      };
    }
    if (card.graceStatus === 'soon') {
      return {
        score: 820 + (45 - card.daysToGraceEnd) + (card.rate || 0) * 0.2,
        level: 'high',
        reason: `Грейс до ${formatIsoDateRu(card.graceEndDate)} (${card.daysToGraceEnd} дн.)${card.rate > 0 ? ` → ${formatPercent(card.rate)}` : ''}`,
      };
    }
    if (card.graceStatus === 'none' && card.rate > 0) {
      return {
        score: 250 + card.rate * 10,
        level: card.rate >= 20 ? 'high' : 'medium',
        reason: `Кредитка под ${formatPercent(card.rate)} годовых`,
      };
    }
    if (card.graceStatus === 'active') {
      return {
        score: 120 + (card.rate || 0) * 0.5,
        level: 'low',
        reason: `В грейсе ещё ${card.daysToGraceEnd} дн.`,
      };
    }
    return { score: 60, level: 'low', reason: 'Без процентов' };
  }

  if (type === 'loan' || type === 'mortgage') {
    if (effectiveRate > 0) {
      const level = effectiveRate >= 18 ? 'high' : (effectiveRate >= 10 ? 'medium' : 'low');
      const reason = type === 'mortgage' && effectiveRate <= 10
        ? `Льготная ставка ${formatPercent(effectiveRate)}`
        : `Ставка ${formatPercent(effectiveRate)}${monthlyInterestNow > 0 ? ` · ~${Math.round(monthlyInterestNow).toLocaleString('ru-RU')} ₽/мес на %` : ''}`;
      return {
        score: 200 + effectiveRate * 10,
        level,
        reason,
      };
    }
    return { score: 90, level: 'low', reason: 'Укажите ставку % для приоритета' };
  }

  if (type === 'installment') {
    return {
      score: 15,
      level: 'low',
      reason: '0% — выгоднее платить по графику',
    };
  }

  // other
  if (nearestDeadlineDays !== null && nearestDeadlineDays <= 30) {
    return {
      score: 760 + Math.max(0, 30 - nearestDeadlineDays),
      level: 'high',
      reason: `Вернуть ${formatDaysLeft(nearestDeadlineDays)}`,
    };
  }
  return { score: 40, level: 'low', reason: 'Без процентов' };
}

// ============================================================================
// Сводка и сортировка списка долгов
// ============================================================================

export function calcDebtsAnalytics(debts, { sortMode = 'smart', today = startOfToday() } = {}) {
  const normalized = (debts || []).map(normalizeDebt);
  const activeRaw = normalized.filter((d) => d.is_active);
  const archived = normalized.filter((d) => !d.is_active);

  const analyzed = activeRaw.map((d) => analyzeDebt(d, today));

  // Присваиваем ранги приоритета по smart-сортировке (для бейджей #1, #2...)
  const byPriority = analyzed
    .filter((a) => a.debt.amount > 0)
    .slice()
    .sort((a, b) => (b.priorityScore - a.priorityScore) || (a.debt.amount - b.debt.amount));
  const rankMap = new Map();
  byPriority.forEach((item, idx) => rankMap.set(item.debt.id, idx + 1));
  analyzed.forEach((item) => {
    item.priorityRank = rankMap.get(item.debt.id) || null;
  });

  // Сортируем по выбранному режиму
  const sorted = analyzed.slice().sort((a, b) => {
    if (sortMode === 'avalanche') {
      const rateA = a.effectiveRate || (a.headlineRate || 0) * 0.01;
      const rateB = b.effectiveRate || (b.headlineRate || 0) * 0.01;
      if (rateB !== rateA) return rateB - rateA;
      return b.debt.amount - a.debt.amount;
    }
    if (sortMode === 'snowball') {
      if (a.debt.amount === 0 && b.debt.amount > 0) return 1;
      if (b.debt.amount === 0 && a.debt.amount > 0) return -1;
      if (a.debt.amount !== b.debt.amount) return a.debt.amount - b.debt.amount;
      return b.priorityScore - a.priorityScore;
    }
    if (sortMode === 'date') {
      const dA = a.nearestDeadlineDays !== null ? a.nearestDeadlineDays : 99999;
      const dB = b.nearestDeadlineDays !== null ? b.nearestDeadlineDays : 99999;
      if (dA !== dB) return dA - dB;
      return b.priorityScore - a.priorityScore;
    }
    // smart (default)
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return a.debt.sort_order - b.debt.sort_order;
  });

  const total = sumBy(activeRaw, (d) => d.amount);
  const mortgage = sumBy(activeRaw.filter((d) => d.is_mortgage), (d) => d.amount);
  const withoutMortgage = round2(total - mortgage);

  const monthlyLoadTotal = sumBy(analyzed, (a) => a.monthlyLoad);
  const monthlyInterestTotal = sumBy(analyzed, (a) => a.monthlyInterestNow);
  const remainingInterestTotal = sumBy(
    analyzed.filter((a) => a.schedule && a.schedule.valid),
    (a) => a.schedule.totalInterest
  );

  // Самое ближайшее событие (платёж или конец грейса)
  let nearestEvent = null;
  for (const item of analyzed) {
    if (item.debt.amount <= 0 || item.nearestDeadlineDays === null) continue;
    if (!nearestEvent || item.nearestDeadlineDays < nearestEvent.daysLeft) {
      nearestEvent = {
        debtId: item.debt.id,
        debtName: item.debt.name,
        kind: item.nearestDeadlineKind,
        dateIso: item.nearestDeadlineIso,
        daysLeft: item.nearestDeadlineDays,
        amount: item.nearestDeadlineAmount,
      };
    }
  }

  const urgentGraceItems = analyzed.filter(
    (a) => a.card && (a.card.graceStatus === 'expired' || a.card.graceStatus === 'critical' || a.card.graceStatus === 'soon')
  );

  return {
    items: sorted,
    archived,
    total,
    mortgage,
    withoutMortgage,
    hasMortgage: activeRaw.some((d) => d.is_mortgage),
    monthlyLoadTotal,
    monthlyInterestTotal,
    remainingInterestTotal,
    nearestEvent,
    urgentGraceItems,
    topPriority: byPriority[0] || null,
  };
}

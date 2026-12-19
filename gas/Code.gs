/**
 * Трекер личных финансов v2 — Google Apps Script Backend
 *
 * Развёртывание:
 * 1. Откройте таблицу Google Sheets -> Расширения -> Apps Script.
 * 2. Вставьте этот код в Code.gs и сохраните.
 * 3. Выберите функцию initApiToken и нажмите «Выполнить» — в журнале появится API_TOKEN.
 * 4. Нажмите «Начать развёртывание» -> «Новое развёртывание» -> «Веб-приложение»:
 *    - Запуск от имени: «От моего имени» (Me)
 *    - У кого есть доступ: «Все» (Anyone)
 * 5. Скопируйте URL веб-приложения и API_TOKEN в настройки PWA.
 */

const TZ = 'Europe/Moscow';
const SHEETS = {
  DASHBOARD: 'Dashboard',
  DEBTS: 'Debts',
  TEMPLATES: 'Templates',
  REGULAR: 'Regular',
  EXTRA: 'Extra',
};

const VALID_PERIODS = ['5-20', '20-5'];
const VALID_EXTRA_PERIODS = ['5-20', '20-5', 'draft'];
const VALID_STATUSES = ['pending', 'reserved', 'paid'];
const VALID_DEBT_TYPES = ['loan', 'mortgage', 'installment', 'credit_card', 'other'];
const DEBT_COLS = 17;
const DEBT_HEADERS = [
  'id', 'name', 'amount', 'is_mortgage', 'sort_order', 'is_active', 'note', 'updated_at',
  'debt_type', 'interest_rate', 'monthly_payment', 'payment_day',
  'end_date', 'grace_end_date', 'credit_limit', 'min_payment_pct', 'last_paid_date',
];
const TG_AUTH_MAX_AGE_SEC = 86400; // 24 часа

// ============================================================================
// Служебные функции (запускаются вручную из редактора Apps Script)
// ============================================================================

/**
 * Генерирует криптостойкий API_TOKEN (если ещё не задан) и сохраняет его
 * в Script Properties. Выводит токен в журнал выполнения.
 */
function initApiToken() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('API_TOKEN');
  if (!token) {
    token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40);
    props.setProperty('API_TOKEN', token);
    Logger.log('Создан новый API_TOKEN: ' + token);
  } else {
    Logger.log('Текущий API_TOKEN: ' + token);
  }
  if (!props.getProperty('DATA_REV')) {
    props.setProperty('DATA_REV', '1');
  }
  return token;
}

/**
 * Принудительная смена токена (если нужно отозвать доступ со старых устройств).
 */
function rotateApiToken() {
  const props = PropertiesService.getScriptProperties();
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40);
  props.setProperty('API_TOKEN', token);
  Logger.log('Новый API_TOKEN: ' + token);
  return token;
}

/**
 * Быстрая проверка настроек Telegram Mini App в Script Properties.
 * Задайте в «Настройки проекта -> Свойства скрипта»:
 *   - TG_BOT_TOKEN: токен бота из @BotFather
 *   - TG_ALLOWED_USER_IDS: Telegram ID пользователей через запятую (например, 123456789,987654321)
 */
function checkTelegramConfig() {
  const props = PropertiesService.getScriptProperties();
  const hasToken = Boolean(props.getProperty('TG_BOT_TOKEN'));
  const allowed = props.getProperty('TG_ALLOWED_USER_IDS') || '(не задан)';
  Logger.log('TG_BOT_TOKEN задан: ' + hasToken);
  Logger.log('TG_ALLOWED_USER_IDS: ' + allowed);
}

/**
 * Служебная функция миграции листа Debts (добавляет заголовки новых колонок I..Q).
 * Также вызывается автоматически при первом сохранении любого долга.
 */
function migrateDebtsSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getSheetOrThrow(ss, SHEETS.DEBTS);
  ensureDebtSchema(sheet);
  SpreadsheetApp.flush();
  Logger.log('Лист Debts обновлён до ' + DEBT_COLS + ' колонок.');
}

// ============================================================================
// Точки входа Web App
// ============================================================================

function doGet() {
  return jsonResponse({
    ok: true,
    data: { service: 'finance-tracker-v2', status: 'alive' },
    error: null,
  });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, data: null, error: 'EMPTY_BODY' });
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse({ ok: false, data: null, error: 'INVALID_JSON' });
    }

    const auth = authenticateRequest(payload);
    if (!auth.ok) {
      const errResp = { ok: false, data: null, error: auth.error };
      if (auth.details) errResp.details = auth.details;
      return jsonResponse(errResp);
    }

    const action = String(payload.action || '');
    const data = payload.data || {};

    // Быстрые read-only действия без LockService
    if (action === 'ping') {
      return jsonResponse({
        ok: true,
        data: { rev: getRev(), now: nowIso(), authMode: auth.mode, tgUser: auth.tgUser || null },
        error: null,
      });
    }
    if (action === 'getMonth') {
      return jsonResponse({ ok: true, data: handleGetMonth(data), error: null });
    }

    // Все пишущие операции защищены LockService
    const lock = LockService.getScriptLock();
    const acquired = lock.tryLock(12000);
    if (!acquired) {
      return jsonResponse({ ok: false, data: null, error: 'SERVER_BUSY' });
    }

    try {
      const result = dispatchWriteAction(action, data);
      return jsonResponse({ ok: true, data: result, error: null });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({
      ok: false,
      data: null,
      error: err && err.message ? String(err.message) : String(err),
    });
  }
}

function dispatchWriteAction(action, data, opts) {
  switch (action) {
    case 'initMonth':
      return handleInitMonth(data, opts);
    case 'upsertRegular':
      return handleUpsertRegular(data, opts);
    case 'deleteRegular':
      return handleDeleteById(SHEETS.REGULAR, data.id, opts);
    case 'upsertExtra':
      return handleUpsertExtra(data, opts);
    case 'deleteExtra':
      return handleDeleteById(SHEETS.EXTRA, data.id, opts);
    case 'upsertDebt':
      return handleUpsertDebt(data, opts);
    case 'deleteDebt':
      return handleDeleteById(SHEETS.DEBTS, data.id, opts);
    case 'upsertTemplate':
      return handleUpsertTemplate(data, opts);
    case 'deleteTemplate':
      return handleDeleteById(SHEETS.TEMPLATES, data.id, opts);
    case 'syncBatch':
      return handleSyncBatch(data);
    default:
      throw new Error('UNKNOWN_ACTION: ' + action);
  }
}

// ============================================================================
// Обработчики чтения
// ============================================================================

function handleGetMonth(data) {
  const month = normalizeMonth(data.month) || currentMonthIso();
  const currentRev = getRev();

  if (data.knownRev && String(data.knownRev) === String(currentRev)) {
    return { unchanged: true, rev: currentRev, month: month };
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const debts = readDebts(ss);
  const templates = readTemplates(ss);
  const allRegular = readRegular(ss);
  const allExtra = readExtra(ss);

  const monthSet = {};
  allRegular.forEach(function (r) { if (r.month) monthSet[r.month] = true; });
  allExtra.forEach(function (e) { if (e.month) monthSet[e.month] = true; });
  const availableMonths = Object.keys(monthSet).sort();

  const regular = allRegular
    .filter(function (r) { return r.month === month; })
    .sort(sortByOrderAndDay);

  const extra = allExtra
    .filter(function (e) { return e.month === month; })
    .sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); });

  // Ищем незакрытые черновики в предыдущем месяце (чтобы предложить перенести при initMonth)
  const prevMonth = getPrevMonth(month);
  const prevDraftsCount = allExtra.filter(function (e) {
    return e.month === prevMonth && (e.period === 'draft' || e.amount === null) && e.status !== 'paid';
  }).length;

  return {
    unchanged: false,
    rev: currentRev,
    month: month,
    debts: debts,
    templates: templates,
    regular: regular,
    extra: extra,
    availableMonths: availableMonths,
    prevMonth: prevMonth,
    prevDraftsCount: prevDraftsCount,
  };
}

// ============================================================================
// Обработчики записи
// ============================================================================

function handleInitMonth(data, opts) {
  const deferCommit = Boolean(opts && opts.deferCommit);
  const month = normalizeMonth(data.month);
  if (!month) throw new Error('VALIDATION_ERROR: INVALID_MONTH');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const regSheet = getSheetOrThrow(ss, SHEETS.REGULAR);
  const existingRegular = readRegular(ss).filter(function (r) { return r.month === month; });

  if (existingRegular.length === 0) {
    const templates = readTemplates(ss).filter(function (t) { return t.is_active; });
    const ts = nowIso();
    const rowsToAppend = [
      [Utilities.getUuid(), month, '5-20', 'salary', 5, 'ЗП 5-го', 0, 'pending', 0, ts],
      [Utilities.getUuid(), month, '20-5', 'salary', 20, 'ЗП 20-го', 0, 'pending', 0, ts],
    ];

    templates.forEach(function (t, idx) {
      rowsToAppend.push([
        Utilities.getUuid(),
        month,
        t.period,
        'expense',
        t.day || 1,
        t.title,
        round2(t.default_amount),
        'pending',
        t.sort_order || (idx + 1),
        ts,
      ]);
    });

    const startRow = regSheet.getLastRow() + 1;
    const range = regSheet.getRange(startRow, 1, rowsToAppend.length, 10);
    formatRegularRowRanges(regSheet, startRow, rowsToAppend.length);
    range.setValues(rowsToAppend);
  }

  // Перенос незакрытых черновиков из предыдущего месяца (если запрошен)
  const carryFrom = normalizeMonth(data.carryDraftsFromMonth);
  let carriedCount = 0;
  if (carryFrom && carryFrom !== month) {
    const extraSheet = getSheetOrThrow(ss, SHEETS.EXTRA);
    const lastRow = extraSheet.getLastRow();
    if (lastRow >= 2) {
      const displayVals = extraSheet.getRange(2, 1, lastRow - 1, 10).getDisplayValues();
      const rawVals = extraSheet.getRange(2, 1, lastRow - 1, 10).getValues();
      const ts = nowIso();
      for (var i = 0; i < displayVals.length; i++) {
        const rowMonth = String(displayVals[i][1]).trim();
        const rowPeriod = String(displayVals[i][2]).trim();
        const rowAmountRaw = rawVals[i][5];
        const rowStatus = String(displayVals[i][6]).trim();
        const isDraft = rowPeriod === 'draft' || rowAmountRaw === '' || rowAmountRaw === null;
        if (rowMonth === carryFrom && isDraft && rowStatus !== 'paid') {
          const rowIndex = i + 2;
          extraSheet.getRange(rowIndex, 2).setNumberFormat('@').setValue(month);
          extraSheet.getRange(rowIndex, 10).setNumberFormat('@').setValue(ts);
          carriedCount++;
        }
      }
    }
  }

  // Обновляем месяц на Dashboard, чтобы таблица показывала актуальный месяц
  const dash = ss.getSheetByName(SHEETS.DASHBOARD);
  if (dash) {
    dash.getRange('B1').setNumberFormat('@').setValue(month);
  }

  if (deferCommit) {
    return { month: month, carriedDrafts: carriedCount };
  }

  SpreadsheetApp.flush();
  const rev = bumpRev();
  const monthData = handleGetMonth({ month: month });
  monthData.rev = rev;
  monthData.carriedDrafts = carriedCount;
  return monthData;
}

function handleUpsertRegular(data, opts) {
  const deferCommit = Boolean(opts && opts.deferCommit);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getSheetOrThrow(ss, SHEETS.REGULAR);

  const id = sanitizeId(data.id) || Utilities.getUuid();
  const rowIndex = findRowById(sheet, id);
  const ts = nowIso();

  let existing = null;
  if (rowIndex > 0) {
    existing = rowToRegular(
      sheet.getRange(rowIndex, 1, 1, 10).getValues()[0],
      sheet.getRange(rowIndex, 1, 1, 10).getDisplayValues()[0]
    );
  }

  const month = normalizeMonth(data.month !== undefined ? data.month : (existing && existing.month));
  if (!month) throw new Error('VALIDATION_ERROR: INVALID_MONTH');

  const period = normalizeEnum(data.period !== undefined ? data.period : (existing && existing.period), VALID_PERIODS, '5-20');
  const kind = normalizeEnum(data.kind !== undefined ? data.kind : (existing && existing.kind), ['salary', 'expense'], 'expense');
  const day = toInt(data.day !== undefined ? data.day : (existing ? existing.day : (period === '5-20' ? 5 : 20)), 1);
  const title = String(data.title !== undefined ? data.title : (existing ? existing.title : '')).trim();
  if (!title) throw new Error('VALIDATION_ERROR: EMPTY_TITLE');

  const amount = toNonNegativeNumber(data.amount !== undefined ? data.amount : (existing ? existing.amount : 0), 0);
  const status = normalizeEnum(data.status !== undefined ? data.status : (existing && existing.status), VALID_STATUSES, 'pending');
  const sortOrder = toInt(data.sort_order !== undefined ? data.sort_order : (existing ? existing.sort_order : 99), 99);

  const rowValues = [id, month, period, kind, day, title, amount, status, sortOrder, ts];
  const targetRow = rowIndex > 0 ? rowIndex : sheet.getLastRow() + 1;
  formatRegularRowRanges(sheet, targetRow, 1);
  sheet.getRange(targetRow, 1, 1, 10).setValues([rowValues]);

  const item = { id: id, month: month, period: period, kind: kind, day: day, title: title, amount: amount, status: status, sort_order: sortOrder, updated_at: ts };
  if (deferCommit) {
    return { item: item };
  }
  SpreadsheetApp.flush();
  const rev = bumpRev();
  return { rev: rev, item: item };
}

function handleUpsertExtra(data, opts) {
  const deferCommit = Boolean(opts && opts.deferCommit);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getSheetOrThrow(ss, SHEETS.EXTRA);

  const id = sanitizeId(data.id) || Utilities.getUuid();
  const rowIndex = findRowById(sheet, id);
  const ts = nowIso();

  let existing = null;
  if (rowIndex > 0) {
    existing = rowToExtra(
      sheet.getRange(rowIndex, 1, 1, 10).getValues()[0],
      sheet.getRange(rowIndex, 1, 1, 10).getDisplayValues()[0]
    );
  }

  const month = normalizeMonth(data.month !== undefined ? data.month : (existing && existing.month));
  if (!month) throw new Error('VALIDATION_ERROR: INVALID_MONTH');

  const period = normalizeEnum(data.period !== undefined ? data.period : (existing && existing.period), VALID_EXTRA_PERIODS, 'draft');
  const kind = normalizeEnum(data.kind !== undefined ? data.kind : (existing && existing.kind), ['expense', 'income'], 'expense');
  const title = String(data.title !== undefined ? data.title : (existing ? existing.title : '')).trim();
  if (!title) throw new Error('VALIDATION_ERROR: EMPTY_TITLE');

  let amountCell = '';
  let amountOut = null;
  const rawAmount = data.amount !== undefined ? data.amount : (existing ? existing.amount : null);
  if (rawAmount !== null && rawAmount !== '' && rawAmount !== undefined) {
    amountOut = toNonNegativeNumber(rawAmount, 0);
    amountCell = amountOut;
  }

  const status = normalizeEnum(data.status !== undefined ? data.status : (existing && existing.status), VALID_STATUSES, 'pending');
  const note = String(data.note !== undefined ? data.note : (existing ? existing.note : '')).trim();
  const createdAt = (existing && existing.created_at) || (data.created_at ? String(data.created_at) : ts);

  const rowValues = [id, month, period, kind, title, amountCell, status, note, createdAt, ts];
  const targetRow = rowIndex > 0 ? rowIndex : sheet.getLastRow() + 1;
  formatExtraRowRanges(sheet, targetRow, 1);
  sheet.getRange(targetRow, 1, 1, 10).setValues([rowValues]);

  const item = {
    id: id, month: month, period: period, kind: kind, title: title,
    amount: amountOut, status: status, note: note, created_at: createdAt, updated_at: ts,
  };
  if (deferCommit) {
    return { item: item };
  }
  SpreadsheetApp.flush();
  const rev = bumpRev();
  return { rev: rev, item: item };
}

function handleUpsertDebt(data, opts) {
  const deferCommit = Boolean(opts && opts.deferCommit);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getSheetOrThrow(ss, SHEETS.DEBTS);
  ensureDebtSchema(sheet);

  const id = sanitizeId(data.id) || Utilities.getUuid();
  const rowIndex = findRowById(sheet, id);
  const ts = nowIso();

  let existing = null;
  if (rowIndex > 0) {
    existing = rowToDebt(
      sheet.getRange(rowIndex, 1, 1, DEBT_COLS).getValues()[0],
      sheet.getRange(rowIndex, 1, 1, DEBT_COLS).getDisplayValues()[0]
    );
  }

  const name = String(data.name !== undefined ? data.name : (existing ? existing.name : '')).trim();
  if (!name) throw new Error('VALIDATION_ERROR: EMPTY_NAME');

  const amount = toNonNegativeNumber(data.amount !== undefined ? data.amount : (existing ? existing.amount : 0), 0);

  let debtType;
  if (data.debt_type !== undefined) {
    debtType = normalizeEnum(data.debt_type, VALID_DEBT_TYPES, 'other');
  } else if (data.is_mortgage !== undefined) {
    const flag = toBool(data.is_mortgage);
    if (flag) {
      debtType = 'mortgage';
    } else if (existing && existing.debt_type && existing.debt_type !== 'mortgage') {
      debtType = existing.debt_type;
    } else {
      debtType = 'other';
    }
  } else if (existing) {
    debtType = existing.debt_type || (existing.is_mortgage ? 'mortgage' : 'other');
  } else {
    debtType = 'other';
  }
  const isMortgage = debtType === 'mortgage';

  const sortOrder = toInt(data.sort_order !== undefined ? data.sort_order : (existing ? existing.sort_order : sheet.getLastRow()), 1);
  const isActive = toBool(data.is_active !== undefined ? data.is_active : (existing ? existing.is_active : true));
  const note = String(data.note !== undefined ? data.note : (existing ? existing.note : '')).trim();

  const interestRate = toOptionalNonNegativeNumber(
    data.interest_rate !== undefined ? data.interest_rate : (existing ? existing.interest_rate : null)
  );
  const monthlyPayment = toOptionalNonNegativeNumber(
    data.monthly_payment !== undefined ? data.monthly_payment : (existing ? existing.monthly_payment : null)
  );
  const paymentDay = toOptionalDay(
    data.payment_day !== undefined ? data.payment_day : (existing ? existing.payment_day : null)
  );
  const endDate = normalizeIsoDate(
    data.end_date !== undefined ? data.end_date : (existing ? existing.end_date : '')
  );
  const graceEndDate = normalizeIsoDate(
    data.grace_end_date !== undefined ? data.grace_end_date : (existing ? existing.grace_end_date : '')
  );
  const creditLimit = toOptionalNonNegativeNumber(
    data.credit_limit !== undefined ? data.credit_limit : (existing ? existing.credit_limit : null)
  );
  const minPaymentPct = toOptionalNonNegativeNumber(
    data.min_payment_pct !== undefined ? data.min_payment_pct : (existing ? existing.min_payment_pct : null)
  );
  const lastPaidDate = normalizeIsoDate(
    data.last_paid_date !== undefined ? data.last_paid_date : (existing ? existing.last_paid_date : '')
  );

  const rowValues = [
    id,
    name,
    amount,
    isMortgage,
    sortOrder,
    isActive,
    note,
    ts,
    debtType,
    interestRate === null ? '' : interestRate,
    monthlyPayment === null ? '' : monthlyPayment,
    paymentDay === null ? '' : paymentDay,
    endDate,
    graceEndDate,
    creditLimit === null ? '' : creditLimit,
    minPaymentPct === null ? '' : minPaymentPct,
    lastPaidDate,
  ];
  const targetRow = rowIndex > 0 ? rowIndex : sheet.getLastRow() + 1;
  formatDebtRowRanges(sheet, targetRow, 1);
  sheet.getRange(targetRow, 1, 1, DEBT_COLS).setValues([rowValues]);

  const item = {
    id: id,
    name: name,
    amount: amount,
    is_mortgage: isMortgage,
    sort_order: sortOrder,
    is_active: isActive,
    note: note,
    updated_at: ts,
    debt_type: debtType,
    interest_rate: interestRate,
    monthly_payment: monthlyPayment,
    payment_day: paymentDay,
    end_date: endDate,
    grace_end_date: graceEndDate,
    credit_limit: creditLimit,
    min_payment_pct: minPaymentPct,
    last_paid_date: lastPaidDate,
  };
  if (deferCommit) {
    return { item: item };
  }
  SpreadsheetApp.flush();
  const rev = bumpRev();
  return { rev: rev, item: item };
}

function handleUpsertTemplate(data, opts) {
  const deferCommit = Boolean(opts && opts.deferCommit);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getSheetOrThrow(ss, SHEETS.TEMPLATES);

  const id = sanitizeId(data.id) || Utilities.getUuid();
  const rowIndex = findRowById(sheet, id);

  let existing = null;
  if (rowIndex > 0) {
    existing = rowToTemplate(
      sheet.getRange(rowIndex, 1, 1, 7).getValues()[0],
      sheet.getRange(rowIndex, 1, 1, 7).getDisplayValues()[0]
    );
  }

  const period = normalizeEnum(data.period !== undefined ? data.period : (existing && existing.period), VALID_PERIODS, '5-20');
  const day = toInt(data.day !== undefined ? data.day : (existing ? existing.day : (period === '5-20' ? 5 : 20)), 1);
  const title = String(data.title !== undefined ? data.title : (existing ? existing.title : '')).trim();
  if (!title) throw new Error('VALIDATION_ERROR: EMPTY_TITLE');

  const defaultAmount = toNonNegativeNumber(data.default_amount !== undefined ? data.default_amount : (existing ? existing.default_amount : 0), 0);
  const sortOrder = toInt(data.sort_order !== undefined ? data.sort_order : (existing ? existing.sort_order : sheet.getLastRow()), 1);
  const isActive = toBool(data.is_active !== undefined ? data.is_active : (existing ? existing.is_active : true));

  const rowValues = [id, period, day, title, defaultAmount, sortOrder, isActive];
  const targetRow = rowIndex > 0 ? rowIndex : sheet.getLastRow() + 1;
  formatTemplateRowRanges(sheet, targetRow, 1);
  sheet.getRange(targetRow, 1, 1, 7).setValues([rowValues]);

  const item = { id: id, period: period, day: day, title: title, default_amount: defaultAmount, sort_order: sortOrder, is_active: isActive };
  if (deferCommit) {
    return { item: item };
  }
  SpreadsheetApp.flush();
  const rev = bumpRev();
  return { rev: rev, item: item };
}

function handleDeleteById(sheetName, id, opts) {
  const deferCommit = Boolean(opts && opts.deferCommit);
  const cleanId = sanitizeId(id);
  if (!cleanId) throw new Error('VALIDATION_ERROR: MISSING_ID');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getSheetOrThrow(ss, sheetName);
  const rowIndex = findRowById(sheet, cleanId);
  if (rowIndex > 0) {
    sheet.deleteRow(rowIndex);
    if (!deferCommit) {
      SpreadsheetApp.flush();
    }
  }
  if (deferCommit) {
    return { deleted: rowIndex > 0, id: cleanId };
  }
  const rev = bumpRev();
  return { rev: rev, deleted: rowIndex > 0, id: cleanId };
}

function handleSyncBatch(data) {
  const ops = Array.isArray(data.ops) ? data.ops.slice(0, 15) : [];
  const results = [];
  let succeeded = 0;

  for (var i = 0; i < ops.length; i++) {
    const op = ops[i];
    const opId = op && op.opId ? String(op.opId) : null;
    if (!op || !op.action || op.action === 'syncBatch') {
      results.push({ opId: opId, ok: false, data: null, error: 'UNKNOWN_ACTION' });
      continue;
    }
    try {
      const opResult = dispatchWriteAction(String(op.action), op.data || {}, { deferCommit: true });
      succeeded++;
      results.push({ opId: opId, ok: true, data: opResult, error: null });
    } catch (opErr) {
      results.push({
        opId: opId,
        ok: false,
        data: null,
        error: opErr && opErr.message ? String(opErr.message) : String(opErr),
      });
    }
  }

  let rev = getRev();
  if (succeeded > 0) {
    SpreadsheetApp.flush();
    rev = bumpRev();
  }
  return { rev: rev, count: results.length, succeeded: succeeded, results: results };
}

// ============================================================================
// Чтение листов (гибрид getValues + getDisplayValues против автоформата дат/строк)
// ============================================================================

function readDebts(ss) {
  const sheet = ss.getSheetByName(SHEETS.DEBTS);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const n = sheet.getLastRow() - 1;
  const cols = Math.min(Math.max(sheet.getLastColumn(), 8), DEBT_COLS);
  const raw = sheet.getRange(2, 1, n, cols).getValues();
  const disp = sheet.getRange(2, 1, n, cols).getDisplayValues();
  const out = [];
  for (var i = 0; i < n; i++) {
    if (!String(disp[i][0]).trim()) continue;
    out.push(rowToDebt(raw[i], disp[i]));
  }
  return out.sort(function (a, b) { return a.sort_order - b.sort_order; });
}

function readTemplates(ss) {
  const sheet = ss.getSheetByName(SHEETS.TEMPLATES);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const n = sheet.getLastRow() - 1;
  const raw = sheet.getRange(2, 1, n, 7).getValues();
  const disp = sheet.getRange(2, 1, n, 7).getDisplayValues();
  const out = [];
  for (var i = 0; i < n; i++) {
    if (!String(disp[i][0]).trim()) continue;
    out.push(rowToTemplate(raw[i], disp[i]));
  }
  return out.sort(sortByOrderAndDay);
}

function readRegular(ss) {
  const sheet = ss.getSheetByName(SHEETS.REGULAR);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const n = sheet.getLastRow() - 1;
  const raw = sheet.getRange(2, 1, n, 10).getValues();
  const disp = sheet.getRange(2, 1, n, 10).getDisplayValues();
  const out = [];
  for (var i = 0; i < n; i++) {
    if (!String(disp[i][0]).trim()) continue;
    out.push(rowToRegular(raw[i], disp[i]));
  }
  return out;
}

function readExtra(ss) {
  const sheet = ss.getSheetByName(SHEETS.EXTRA);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const n = sheet.getLastRow() - 1;
  const raw = sheet.getRange(2, 1, n, 10).getValues();
  const disp = sheet.getRange(2, 1, n, 10).getDisplayValues();
  const out = [];
  for (var i = 0; i < n; i++) {
    if (!String(disp[i][0]).trim()) continue;
    out.push(rowToExtra(raw[i], disp[i]));
  }
  return out;
}

function rowToDebt(raw, disp) {
  const isMortgageRaw = toBool(raw[3]);
  const rawType = disp.length > 8 ? String(disp[8] || '').trim() : '';
  const interestRate = raw.length > 9 ? toOptionalNonNegativeNumber(raw[9]) : null;
  let debtType;
  if (VALID_DEBT_TYPES.indexOf(rawType) >= 0) {
    debtType = rawType;
  } else if (isMortgageRaw) {
    debtType = 'mortgage';
  } else if (interestRate !== null && interestRate > 0) {
    debtType = 'loan';
  } else {
    debtType = 'other';
  }

  return {
    id: String(disp[0]).trim(),
    name: String(disp[1]).trim(),
    amount: toNonNegativeNumber(raw[2], 0),
    is_mortgage: debtType === 'mortgage',
    sort_order: toInt(raw[4], 1),
    is_active: toBool(raw[5]),
    note: String(disp[6] || '').trim(),
    updated_at: String(disp[7] || '').trim(),
    debt_type: debtType,
    interest_rate: interestRate,
    monthly_payment: raw.length > 10 ? toOptionalNonNegativeNumber(raw[10]) : null,
    payment_day: raw.length > 11 ? toOptionalDay(raw[11]) : null,
    end_date: raw.length > 12 ? normalizeIsoDate(raw[12], disp[12]) : '',
    grace_end_date: raw.length > 13 ? normalizeIsoDate(raw[13], disp[13]) : '',
    credit_limit: raw.length > 14 ? toOptionalNonNegativeNumber(raw[14]) : null,
    min_payment_pct: raw.length > 15 ? toOptionalNonNegativeNumber(raw[15]) : null,
    last_paid_date: raw.length > 16 ? normalizeIsoDate(raw[16], disp[16]) : '',
  };
}

function rowToTemplate(raw, disp) {
  return {
    id: String(disp[0]).trim(),
    period: normalizeEnum(String(disp[1]).trim(), VALID_PERIODS, '5-20'),
    day: toInt(raw[2], 1),
    title: String(disp[3]).trim(),
    default_amount: toNonNegativeNumber(raw[4], 0),
    sort_order: toInt(raw[5], 1),
    is_active: toBool(raw[6]),
  };
}

function rowToRegular(raw, disp) {
  return {
    id: String(disp[0]).trim(),
    month: normalizeMonth(disp[1]) || String(disp[1]).trim(),
    period: normalizeEnum(String(disp[2]).trim(), VALID_PERIODS, '5-20'),
    kind: normalizeEnum(String(disp[3]).trim(), ['salary', 'expense'], 'expense'),
    day: toInt(raw[4], 1),
    title: String(disp[5]).trim(),
    amount: toNonNegativeNumber(raw[6], 0),
    status: normalizeEnum(String(disp[7]).trim(), VALID_STATUSES, 'pending'),
    sort_order: toInt(raw[8], 1),
    updated_at: String(disp[9]).trim(),
  };
}

function rowToExtra(raw, disp) {
  const hasAmount = raw[5] !== '' && raw[5] !== null && raw[5] !== undefined;
  return {
    id: String(disp[0]).trim(),
    month: normalizeMonth(disp[1]) || String(disp[1]).trim(),
    period: normalizeEnum(String(disp[2]).trim(), VALID_EXTRA_PERIODS, 'draft'),
    kind: normalizeEnum(String(disp[3]).trim(), ['expense', 'income'], 'expense'),
    title: String(disp[4]).trim(),
    amount: hasAmount ? toNonNegativeNumber(raw[5], 0) : null,
    status: normalizeEnum(String(disp[6]).trim(), VALID_STATUSES, 'pending'),
    note: String(disp[7]).trim(),
    created_at: String(disp[8]).trim(),
    updated_at: String(disp[9]).trim(),
  };
}

// ============================================================================
// Форматирование строк перед записью (защита от автоконвертации в Sheets)
// ============================================================================

function formatRegularRowRanges(sheet, startRow, numRows) {
  sheet.getRange(startRow, 1, numRows, 4).setNumberFormat('@');
  sheet.getRange(startRow, 5, numRows, 1).setNumberFormat('0');
  sheet.getRange(startRow, 6, numRows, 1).setNumberFormat('@');
  sheet.getRange(startRow, 7, numRows, 1).setNumberFormat('#,##0.00');
  sheet.getRange(startRow, 8, numRows, 1).setNumberFormat('@');
  sheet.getRange(startRow, 9, numRows, 1).setNumberFormat('0');
  sheet.getRange(startRow, 10, numRows, 1).setNumberFormat('@');
}

function formatExtraRowRanges(sheet, startRow, numRows) {
  sheet.getRange(startRow, 1, numRows, 5).setNumberFormat('@');
  sheet.getRange(startRow, 6, numRows, 1).setNumberFormat('#,##0.00');
  sheet.getRange(startRow, 7, numRows, 4).setNumberFormat('@');
}

function ensureDebtSchema(sheet) {
  const maxCols = sheet.getMaxColumns();
  if (maxCols < DEBT_COLS) {
    sheet.insertColumnsAfter(maxCols, DEBT_COLS - maxCols);
  }
  const headerRange = sheet.getRange(1, 1, 1, DEBT_COLS);
  const currentHeaders = headerRange.getDisplayValues()[0];
  let needsUpdate = false;
  const nextHeaders = [];
  for (var i = 0; i < DEBT_COLS; i++) {
    const existing = String(currentHeaders[i] || '').trim();
    if (!existing) {
      nextHeaders.push(DEBT_HEADERS[i]);
      needsUpdate = true;
    } else {
      nextHeaders.push(existing);
    }
  }
  if (needsUpdate) {
    headerRange.setNumberFormat('@').setValues([nextHeaders]);
  }
}

function formatDebtRowRanges(sheet, startRow, numRows) {
  sheet.getRange(startRow, 1, numRows, 2).setNumberFormat('@');
  sheet.getRange(startRow, 3, numRows, 1).setNumberFormat('#,##0.00');
  sheet.getRange(startRow, 5, numRows, 1).setNumberFormat('0');
  sheet.getRange(startRow, 7, numRows, 3).setNumberFormat('@');
  sheet.getRange(startRow, 10, numRows, 1).setNumberFormat('0.00');
  sheet.getRange(startRow, 11, numRows, 1).setNumberFormat('#,##0.00');
  sheet.getRange(startRow, 12, numRows, 1).setNumberFormat('0');
  sheet.getRange(startRow, 13, numRows, 2).setNumberFormat('@');
  sheet.getRange(startRow, 15, numRows, 1).setNumberFormat('#,##0.00');
  sheet.getRange(startRow, 16, numRows, 1).setNumberFormat('0.00');
  sheet.getRange(startRow, 17, numRows, 1).setNumberFormat('@');
}

function formatTemplateRowRanges(sheet, startRow, numRows) {
  sheet.getRange(startRow, 1, numRows, 2).setNumberFormat('@');
  sheet.getRange(startRow, 3, numRows, 1).setNumberFormat('0');
  sheet.getRange(startRow, 4, numRows, 1).setNumberFormat('@');
  sheet.getRange(startRow, 5, numRows, 1).setNumberFormat('#,##0.00');
  sheet.getRange(startRow, 6, numRows, 1).setNumberFormat('0');
}

// ============================================================================
// Утилиты
// ============================================================================

function findRowById(sheet, id) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const finder = sheet
    .getRange(2, 1, lastRow - 1, 1)
    .createTextFinder(String(id))
    .matchEntireCell(true);
  const found = finder.findNext();
  return found ? found.getRow() : -1;
}

function getSheetOrThrow(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('SHEET_NOT_FOUND: ' + name);
  return sheet;
}

function getRev() {
  const v = PropertiesService.getScriptProperties().getProperty('DATA_REV');
  return v ? parseInt(v, 10) : 1;
}

function bumpRev() {
  const props = PropertiesService.getScriptProperties();
  const next = getRev() + 1;
  props.setProperty('DATA_REV', String(next));
  return next;
}

function nowIso() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function currentMonthIso() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM');
}

function normalizeMonth(val) {
  if (!val) return null;
  const s = String(val).trim();
  return /^\d{4}-\d{2}$/.test(s) ? s : null;
}

function getPrevMonth(monthStr) {
  const parts = monthStr.split('-');
  let y = parseInt(parts[0], 10);
  let m = parseInt(parts[1], 10) - 1;
  if (m < 1) { m = 12; y -= 1; }
  return y + '-' + String(m).padStart(2, '0');
}

function normalizeEnum(val, allowed, fallback) {
  const s = String(val || '').trim();
  return allowed.indexOf(s) >= 0 ? s : fallback;
}

function sanitizeId(val) {
  if (!val) return '';
  return String(val).trim().slice(0, 64);
}

function toNonNegativeNumber(val, fallback) {
  if (typeof val === 'number' && !isNaN(val)) return round2(Math.max(0, val));
  const cleaned = String(val === null || val === undefined ? '' : val)
    .replace(/\s+/g, '')
    .replace(',', '.');
  const n = parseFloat(cleaned);
  return isNaN(n) ? fallback : round2(Math.max(0, n));
}

function toOptionalNonNegativeNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && !isNaN(val)) return round2(Math.max(0, val));
  const cleaned = String(val).replace(/\s+/g, '').replace(',', '.');
  if (!cleaned) return null;
  const n = parseFloat(cleaned);
  return isNaN(n) ? null : round2(Math.max(0, n));
}

function toOptionalDay(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = parseInt(String(val), 10);
  if (isNaN(n) || n < 1) return null;
  return Math.min(31, n);
}

function normalizeIsoDate(rawVal, dispVal) {
  const candidates = [dispVal, rawVal];
  for (var i = 0; i < candidates.length; i++) {
    const v = candidates[i];
    if (v === null || v === undefined || v === '') continue;
    if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) {
      return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
    }
    const s = String(v).trim();
    if (!s) continue;
    const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) return isoMatch[1] + '-' + isoMatch[2] + '-' + isoMatch[3];
    const ruMatch = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
    if (ruMatch) {
      return ruMatch[3] + '-' + String(ruMatch[2]).padStart(2, '0') + '-' + String(ruMatch[1]).padStart(2, '0');
    }
  }
  return '';
}

function toInt(val, fallback) {
  const n = parseInt(String(val), 10);
  return isNaN(n) ? fallback : n;
}

function toBool(val) {
  if (typeof val === 'boolean') return val;
  const s = String(val || '').trim().toUpperCase();
  return s === 'TRUE' || s === '1' || s === 'YES';
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function sortByOrderAndDay(a, b) {
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  return (a.day || 0) - (b.day || 0);
}

function constantTimeEquals(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// Авторизация: API_TOKEN (PWA) или Telegram Mini App (initData HMAC-SHA256)
// ============================================================================

function authenticateRequest(payload) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'UNAUTHORIZED' };
  }

  // 1. Авторизация через Telegram Mini App (initData)
  if (typeof payload.tgInitData === 'string' && payload.tgInitData.trim() !== '') {
    return validateTelegramInitData(payload.tgInitData.trim());
  }

  // 2. Классическая авторизация по API_TOKEN (PWA в браузере)
  const expectedToken = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (!expectedToken) {
    return { ok: false, error: 'SERVER_TOKEN_NOT_CONFIGURED' };
  }
  if (typeof payload.token !== 'string' || !constantTimeEquals(payload.token, expectedToken)) {
    return { ok: false, error: 'UNAUTHORIZED' };
  }
  return { ok: true, mode: 'token' };
}

function validateTelegramInitData(initData) {
  const props = PropertiesService.getScriptProperties();
  const botToken = String(props.getProperty('TG_BOT_TOKEN') || '').trim();
  if (!botToken) {
    return { ok: false, error: 'TG_NOT_CONFIGURED' };
  }

  const params = parseQueryString(initData);
  const receivedHash = String(params.hash || '').toLowerCase();
  if (!receivedHash || !/^[0-9a-f]{64}$/.test(receivedHash)) {
    return { ok: false, error: 'TG_INVALID_SIGNATURE' };
  }

  // Собираем data_check_string: все ключи кроме hash, отсортированные по коду символов
  const keys = Object.keys(params)
    .filter(function (k) { return k !== 'hash'; })
    .sort(function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); });

  const dataCheckString = keys
    .map(function (k) { return k + '=' + params[k]; })
    .join('\n');

  // secret_key = HMAC_SHA256(data = bot_token, key = "WebAppData")
  const secretKeyBytes = Utilities.computeHmacSha256Signature(
    Utilities.newBlob(botToken).getBytes(),
    Utilities.newBlob('WebAppData').getBytes()
  );

  // signature = HMAC_SHA256(data = data_check_string, key = secret_key)
  const signatureBytes = Utilities.computeHmacSha256Signature(
    Utilities.newBlob(dataCheckString).getBytes(),
    secretKeyBytes
  );

  const calculatedHash = bytesToHex(signatureBytes);
  if (!constantTimeEquals(calculatedHash, receivedHash)) {
    return { ok: false, error: 'TG_INVALID_SIGNATURE' };
  }

  // Проверка свежести подписи (защита от replay-атак)
  const authDate = parseInt(params.auth_date || '0', 10);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!authDate || Math.abs(nowSec - authDate) > TG_AUTH_MAX_AGE_SEC) {
    return { ok: false, error: 'TG_AUTH_EXPIRED' };
  }

  // Разбираем пользователя и сверяем с белым списком TG_ALLOWED_USER_IDS
  let tgUser = null;
  if (params.user) {
    try {
      tgUser = JSON.parse(params.user);
    } catch (e) {
      return { ok: false, error: 'TG_INVALID_USER' };
    }
  }

  const userId = tgUser && tgUser.id !== undefined ? String(tgUser.id) : '';
  if (!userId) {
    return { ok: false, error: 'TG_INVALID_USER' };
  }

  const allowedRaw = String(props.getProperty('TG_ALLOWED_USER_IDS') || '');
  const allowedIds = allowedRaw
    .split(/[\s,;]+/)
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s.length > 0; });

  if (allowedIds.indexOf(userId) === -1) {
    // Подпись уже проверена (это точно ваш бот), поэтому безопасно вернуть userId для удобной настройки
    return { ok: false, error: 'TG_USER_NOT_ALLOWED', details: { userId: userId } };
  }

  return {
    ok: true,
    mode: 'telegram',
    tgUser: {
      id: userId,
      first_name: String(tgUser.first_name || ''),
      username: String(tgUser.username || ''),
    },
  };
}

function parseQueryString(qs) {
  const result = {};
  const pairs = String(qs || '').split('&');
  for (var i = 0; i < pairs.length; i++) {
    const part = pairs[i];
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx >= 0 ? part.slice(0, eqIdx) : part;
    const rawVal = eqIdx >= 0 ? part.slice(eqIdx + 1) : '';
    const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    const val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
    result[key] = val;
  }
  return result;
}

function bytesToHex(bytes) {
  let hex = '';
  for (var i = 0; i < bytes.length; i++) {
    const b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex;
}

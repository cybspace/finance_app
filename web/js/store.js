/**
 * Хранилище состояния, localStorage-кэш, Optimistic UI, офлайн-очередь и синхронизация вдвоём.
 */

import { callGasApi } from './api.js';
import { generateUuid, getCurrentMonth, round2, shiftMonth } from './calc.js';
import { getTelegramInitData, isTelegramMiniApp } from './telegram.js';

const STORAGE_KEYS = {
  CONFIG: 'fin_v2_config',
  CACHE: 'fin_v2_cache',
  QUEUE: 'fin_v2_queue',
  DEMO: 'fin_v2_demo_data',
};

const POLL_INTERVAL_MS = 60000;

function createDemoSeed() {
  const now = new Date().toISOString();
  const debts = [
    { id: generateUuid(), name: 'Ипотека ВТБ', amount: 4708636.39, is_mortgage: true, sort_order: 1, is_active: true, note: '', updated_at: now },
    { id: generateUuid(), name: 'Совкомбанк', amount: 99542.65, is_mortgage: false, sort_order: 2, is_active: true, note: '', updated_at: now },
    { id: generateUuid(), name: 'Сбербанк', amount: 311812.44, is_mortgage: false, sort_order: 3, is_active: true, note: '', updated_at: now },
  ];
  const templates = [
    { id: generateUuid(), period: '5-20', day: 5, title: 'Кредит за ремонт Халва', default_amount: 13301, sort_order: 1, is_active: true },
    { id: generateUuid(), period: '5-20', day: 5, title: 'Аренда кладовки', default_amount: 3780, sort_order: 2, is_active: true },
    { id: generateUuid(), period: '5-20', day: 10, title: 'Аренда квартиры', default_amount: 60000, sort_order: 3, is_active: true },
    { id: generateUuid(), period: '5-20', day: 10, title: 'ЖКХ, МЭС, Капрем, Мусор, Интернет', default_amount: 18294.01, sort_order: 4, is_active: true },
    { id: generateUuid(), period: '5-20', day: 10, title: 'Продукты', default_amount: 40000, sort_order: 5, is_active: true },
    { id: generateUuid(), period: '5-20', day: 10, title: 'Мобильная связь', default_amount: 1400, sort_order: 6, is_active: true },
    { id: generateUuid(), period: '5-20', day: 15, title: 'Ипотека', default_amount: 26500, sort_order: 7, is_active: true },
    { id: generateUuid(), period: '20-5', day: 20, title: 'Продукты', default_amount: 40000, sort_order: 8, is_active: true },
    { id: generateUuid(), period: '20-5', day: 20, title: 'Бычок Рамана', default_amount: 3000, sort_order: 9, is_active: true },
    { id: generateUuid(), period: '20-5', day: 20, title: 'Преданным на масло (Ашрам санкиртаны)', default_amount: 0, sort_order: 10, is_active: true },
    { id: generateUuid(), period: '20-5', day: 22, title: 'Кредит Сбера', default_amount: 15686.98, sort_order: 11, is_active: true },
  ];
  return { debts, templates, regular: [], extra: [] };
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Игнорируем переполнение квоты
  }
}

class FinanceStore {
  constructor() {
    this.listeners = new Set();
    this.config = readJson(STORAGE_KEYS.CONFIG, { url: '', token: '', demoMode: false });
    this.queue = readJson(STORAGE_KEYS.QUEUE, []);

    const cached = readJson(STORAGE_KEYS.CACHE, null);
    this.state = {
      tab: 'month',
      month: (cached && cached.month) || getCurrentMonth(),
      extraFilter: 'all',
      collapsedPeriods: {},
      rev: (cached && cached.rev) || null,
      cachedMonth: (cached && cached.month) || null,
      debts: (cached && cached.debts) || [],
      templates: (cached && cached.templates) || [],
      regular: (cached && cached.regular) || [],
      extra: (cached && cached.extra) || [],
      availableMonths: (cached && cached.availableMonths) || [],
      prevMonth: shiftMonth((cached && cached.month) || getCurrentMonth(), -1),
      prevDraftsCount: (cached && cached.prevDraftsCount) || 0,
      syncStatus: this.isConfigured() ? 'idle' : (this.config.demoMode ? 'demo' : 'unconfigured'),
      syncError: null,
      lastSyncedAt: (cached && cached.lastSyncedAt) || null,
      pendingCount: this.queue.length,
    };

    this._flushing = false;
    this._syncing = false;
    this._lastVisibilityCheck = 0;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    this.state.pendingCount = this.queue.length;
    for (const fn of this.listeners) fn(this.state);
  }

  isConfigured() {
    if (this.config.demoMode) return false;
    return Boolean(this.config.url && (this.config.token || isTelegramMiniApp()));
  }

  isDemo() {
    return Boolean(this.config.demoMode);
  }

  getAuthParams() {
    if (isTelegramMiniApp()) {
      return { url: this.config.url, tgInitData: getTelegramInitData() };
    }
    return { url: this.config.url, token: this.config.token };
  }

  /**
   * Проверяет параметры автоподключения при запуске:
   * - ?api=<GAS_URL> (удобно для URL в Telegram @BotFather, не конфликтует с #tgWebAppData)
   * - #setup=<base64({url, token})> (ссылка-приглашение для второго телефона в PWA)
   */
  applyInviteFromHash() {
    let applied = false;

    // 1. Query-параметр ?api= для Telegram Mini App (или быстрого предзаполнения URL)
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const apiUrl = searchParams.get('api');
      if (apiUrl && /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/i.test(apiUrl.trim())) {
        const cleanUrl = apiUrl.trim();
        if (this.config.url !== cleanUrl || this.config.demoMode) {
          this.saveConfig({ url: cleanUrl, token: this.config.token, demoMode: false });
          applied = isTelegramMiniApp();
        }
      }
    } catch {
      // ignore
    }

    // 2. Hash #setup=<base64> для обычного PWA
    const hash = window.location.hash || '';
    const match = hash.match(/setup=([A-Za-z0-9\-_=+/]+)/);
    if (match) {
      try {
        const jsonStr = atob(decodeURIComponent(match[1]));
        const parsed = JSON.parse(jsonStr);
        if (parsed && parsed.url && parsed.token) {
          this.saveConfig({ url: parsed.url.trim(), token: parsed.token.trim(), demoMode: false });
          history.replaceState(null, '', window.location.pathname + window.location.search);
          return true;
        }
      } catch {
        // Некорректная ссылка — игнорируем
      }
    }

    return applied;
  }

  buildInviteUrl() {
    if (!this.config.url || !this.config.token) return '';
    const encoded = btoa(JSON.stringify({ url: this.config.url, token: this.config.token }));
    const base = window.location.origin + window.location.pathname;
    return `${base}#setup=${encodeURIComponent(encoded)}`;
  }

  buildTelegramMiniAppUrl() {
    if (!this.config.url) return '';
    const base = window.location.origin + window.location.pathname;
    return `${base}?api=${encodeURIComponent(this.config.url)}`;
  }

  saveConfig({ url, token, demoMode = false }) {
    this.config = {
      url: String(url || '').trim(),
      token: String(token || '').trim(),
      demoMode: Boolean(demoMode),
    };
    writeJson(STORAGE_KEYS.CONFIG, this.config);

    if (this.config.demoMode) {
      this.state.syncStatus = 'demo';
      this.state.syncError = null;
      this.loadDemoMonth(this.state.month);
    } else if (this.isConfigured()) {
      this.state.rev = null;
      this.state.syncStatus = 'idle';
      this.state.syncError = null;
    } else {
      this.state.syncStatus = 'unconfigured';
    }
    this.emit();
  }

  persistCache() {
    if (this.config.demoMode) return;
    writeJson(STORAGE_KEYS.CACHE, {
      month: this.state.month,
      rev: this.state.rev,
      debts: this.state.debts,
      templates: this.state.templates,
      regular: this.state.regular,
      extra: this.state.extra,
      availableMonths: this.state.availableMonths,
      prevDraftsCount: this.state.prevDraftsCount,
      lastSyncedAt: this.state.lastSyncedAt,
    });
  }

  persistQueue() {
    writeJson(STORAGE_KEYS.QUEUE, this.queue);
    this.state.pendingCount = this.queue.length;
  }

  // --------------------------------------------------------------------------
  // Навигация и UI-состояние
  // --------------------------------------------------------------------------

  setTab(tab) {
    this.state.tab = tab;
    this.emit();
  }

  setExtraFilter(filter) {
    this.state.extraFilter = filter;
    this.emit();
  }

  togglePeriodCollapse(period) {
    this.state.collapsedPeriods[period] = !this.state.collapsedPeriods[period];
    this.emit();
  }

  async selectMonth(month) {
    this.state.month = month;
    this.state.prevMonth = shiftMonth(month, -1);
    if (this.isDemo()) {
      this.loadDemoMonth(month);
      this.emit();
      return;
    }
    // Сбрасываем видимые строки другого месяца на время загрузки
    if (this.state.cachedMonth !== month) {
      this.state.regular = [];
      this.state.extra = [];
      this.state.prevDraftsCount = 0;
    }
    this.emit();
    await this.refresh({ force: true });
  }

  // --------------------------------------------------------------------------
  // Синхронизация и опрос ревизий (для работы вдвоём)
  // --------------------------------------------------------------------------

  startBackgroundSync() {
    window.addEventListener('online', () => {
      if (!this.isConfigured()) return;
      this.flushQueue().then(() => this.refresh({ force: false }));
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.isConfigured()) {
        const now = Date.now();
        if (now - this._lastVisibilityCheck > 10000) {
          this._lastVisibilityCheck = now;
          this.flushQueue().then(() => this.refresh({ force: false }));
        }
      }
    });

    setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine && this.isConfigured()) {
        this.refresh({ force: false });
      }
    }, POLL_INTERVAL_MS);
  }

  async testConnection(url, token = '') {
    if (isTelegramMiniApp() && !token.trim()) {
      return callGasApi({ url: url.trim(), tgInitData: getTelegramInitData(), action: 'ping' });
    }
    return callGasApi({ url: url.trim(), token: token.trim(), action: 'ping' });
  }

  async refresh({ force = false } = {}) {
    if (this.isDemo()) {
      this.loadDemoMonth(this.state.month);
      this.emit();
      return;
    }
    if (!this.isConfigured()) {
      if (this.state.syncStatus !== 'unconfigured') {
        this.state.syncStatus = 'unconfigured';
        this.emit();
      }
      return;
    }
    if (!navigator.onLine) {
      this.state.syncStatus = 'offline';
      this.emit();
      return;
    }
    if (this._syncing) return;

    // Если есть очередь локальных изменений — сначала доотправляем её
    if (this.queue.length > 0) {
      await this.flushQueue();
    }

    this._syncing = true;
    this.state.syncStatus = 'syncing';
    this.state.syncError = null;
    this.emit();

    const requestedMonth = this.state.month;
    const canUseRev = !force && this.state.cachedMonth === requestedMonth && this.state.rev !== null;

    try {
      const res = await callGasApi({
        ...this.getAuthParams(),
        action: 'getMonth',
        data: {
          month: requestedMonth,
          knownRev: canUseRev ? this.state.rev : null,
        },
      });

      // Если пользователь успел переключить месяц во время запроса — игнорируем устаревший ответ
      if (this.state.month !== requestedMonth) return;

      if (!res.unchanged) {
        this.state.debts = res.debts || [];
        this.state.templates = res.templates || [];
        this.state.regular = res.regular || [];
        this.state.extra = res.extra || [];
        this.state.availableMonths = res.availableMonths || [];
        this.state.prevMonth = res.prevMonth || shiftMonth(requestedMonth, -1);
        this.state.prevDraftsCount = res.prevDraftsCount || 0;
        this.state.cachedMonth = requestedMonth;
      }
      this.state.rev = res.rev;
      this.state.lastSyncedAt = new Date().toISOString();
      this.state.syncStatus = this.queue.length > 0 ? 'queued' : 'synced';
      this.persistCache();
    } catch (err) {
      this.state.syncStatus = navigator.onLine ? 'error' : 'offline';
      this.state.syncError = err.message || 'Ошибка синхронизации';
    } finally {
      this._syncing = false;
      this.emit();
    }
  }

  // --------------------------------------------------------------------------
  // Офлайн-очередь мутаций
  // --------------------------------------------------------------------------

  enqueueOp(action, data) {
    this.queue.push({ opId: generateUuid(), action, data, createdAt: Date.now() });
    this.persistQueue();
    this.flushQueue();
  }

  async flushQueue() {
    if (this.isDemo() || !this.isConfigured()) return;
    if (this._flushing || this.queue.length === 0) return;
    if (!navigator.onLine) {
      this.state.syncStatus = 'offline';
      this.emit();
      return;
    }

    this._flushing = true;
    this.state.syncStatus = 'syncing';
    this.emit();

    try {
      while (this.queue.length > 0) {
        const batch = this.queue.slice(0, 15);
        let res;
        if (batch.length === 1) {
          res = await callGasApi({
            ...this.getAuthParams(),
            action: batch[0].action,
            data: batch[0].data,
          });
        } else {
          res = await callGasApi({
            ...this.getAuthParams(),
            action: 'syncBatch',
            data: { ops: batch },
          });
        }

        // Убираем выполненные операции из начала очереди
        const doneIds = new Set(batch.map((b) => b.opId));
        this.queue = this.queue.filter((item) => !doneIds.has(item.opId));
        this.persistQueue();

        if (res && res.rev) {
          this.state.rev = res.rev;
        }
        this.state.lastSyncedAt = new Date().toISOString();
        this.persistCache();
      }
      this.state.syncStatus = 'synced';
      this.state.syncError = null;
    } catch (err) {
      this.state.syncStatus = navigator.onLine ? 'queued' : 'offline';
      this.state.syncError = err.message || 'Ожидает синхронизации';
    } finally {
      this._flushing = false;
      this.emit();
    }
  }

  // --------------------------------------------------------------------------
  // Бизнес-операции (Optimistic UI)
  // --------------------------------------------------------------------------

  async initMonth({ carryDrafts = false } = {}) {
    const month = this.state.month;
    const carryFrom = carryDrafts ? this.state.prevMonth : null;

    if (this.isDemo()) {
      const db = this.getDemoDb();
      const ts = new Date().toISOString();
      if (!db.regular.some((r) => r.month === month)) {
        db.regular.push(
          { id: generateUuid(), month, period: '5-20', kind: 'salary', day: 5, title: 'ЗП 5-го', amount: 0, status: 'pending', sort_order: 0, updated_at: ts },
          { id: generateUuid(), month, period: '20-5', kind: 'salary', day: 20, title: 'ЗП 20-го', amount: 0, status: 'pending', sort_order: 0, updated_at: ts },
        );
        db.templates.filter((t) => t.is_active).forEach((t, idx) => {
          db.regular.push({
            id: generateUuid(), month, period: t.period, kind: 'expense',
            day: t.day, title: t.title, amount: round2(t.default_amount),
            status: 'pending', sort_order: t.sort_order || idx + 1, updated_at: ts,
          });
        });
      }
      if (carryFrom) {
        db.extra.forEach((e) => {
          const isDraft = e.period === 'draft' || e.amount === null;
          if (e.month === carryFrom && isDraft && e.status !== 'paid') {
            e.month = month;
            e.updated_at = ts;
          }
        });
      }
      this.saveDemoDb(db);
      this.loadDemoMonth(month);
      this.emit();
      return { ok: true };
    }

    this.state.syncStatus = 'syncing';
    this.emit();
    try {
      const res = await callGasApi({
        ...this.getAuthParams(),
        action: 'initMonth',
        data: { month, carryDraftsFromMonth: carryFrom },
      });
      this.state.debts = res.debts || this.state.debts;
      this.state.templates = res.templates || this.state.templates;
      this.state.regular = res.regular || [];
      this.state.extra = res.extra || [];
      this.state.availableMonths = res.availableMonths || [];
      this.state.prevDraftsCount = 0;
      this.state.cachedMonth = month;
      this.state.rev = res.rev;
      this.state.lastSyncedAt = new Date().toISOString();
      this.state.syncStatus = 'synced';
      this.persistCache();
      this.emit();
      return { ok: true, carriedDrafts: res.carriedDrafts || 0 };
    } catch (err) {
      this.state.syncStatus = 'error';
      this.state.syncError = err.message;
      this.emit();
      throw err;
    }
  }

  upsertRegular(payload) {
    const ts = new Date().toISOString();
    const id = payload.id || generateUuid();
    const existing = this.state.regular.find((r) => r.id === id);
    const item = {
      id,
      month: payload.month || (existing && existing.month) || this.state.month,
      period: payload.period || (existing && existing.period) || '5-20',
      kind: payload.kind || (existing && existing.kind) || 'expense',
      day: payload.day !== undefined ? payload.day : (existing ? existing.day : 5),
      title: payload.title !== undefined ? payload.title.trim() : (existing ? existing.title : ''),
      amount: round2(payload.amount !== undefined ? payload.amount : (existing ? existing.amount : 0)),
      status: payload.status || (existing && existing.status) || 'pending',
      sort_order: payload.sort_order !== undefined ? payload.sort_order : (existing ? existing.sort_order : this.state.regular.length + 1),
      updated_at: ts,
    };

    if (existing) {
      Object.assign(existing, item);
    } else {
      this.state.regular.push(item);
    }
    this.state.regular.sort((a, b) => (a.sort_order - b.sort_order) || (a.day - b.day));
    this.commitLocalMutation('upsertRegular', item, (db) => {
      const idx = db.regular.findIndex((r) => r.id === id);
      if (idx >= 0) db.regular[idx] = item; else db.regular.push(item);
    });
    return item;
  }

  deleteRegular(id) {
    this.state.regular = this.state.regular.filter((r) => r.id !== id);
    this.commitLocalMutation('deleteRegular', { id }, (db) => {
      db.regular = db.regular.filter((r) => r.id !== id);
    });
  }

  upsertExtra(payload) {
    const ts = new Date().toISOString();
    const id = payload.id || generateUuid();
    const existing = this.state.extra.find((e) => e.id === id);
    const rawAmt = payload.amount !== undefined ? payload.amount : (existing ? existing.amount : null);
    const amount = rawAmt === null || rawAmt === '' ? null : round2(rawAmt);

    const item = {
      id,
      month: payload.month || (existing && existing.month) || this.state.month,
      period: payload.period || (existing && existing.period) || 'draft',
      kind: payload.kind || (existing && existing.kind) || 'expense',
      title: payload.title !== undefined ? payload.title.trim() : (existing ? existing.title : ''),
      amount,
      status: payload.status || (existing && existing.status) || 'pending',
      note: payload.note !== undefined ? payload.note.trim() : (existing ? existing.note : ''),
      created_at: (existing && existing.created_at) || ts,
      updated_at: ts,
    };

    if (existing) {
      Object.assign(existing, item);
    } else {
      this.state.extra.push(item);
    }
    this.commitLocalMutation('upsertExtra', item, (db) => {
      const idx = db.extra.findIndex((e) => e.id === id);
      if (idx >= 0) db.extra[idx] = item; else db.extra.push(item);
    });
    return item;
  }

  deleteExtra(id) {
    this.state.extra = this.state.extra.filter((e) => e.id !== id);
    this.commitLocalMutation('deleteExtra', { id }, (db) => {
      db.extra = db.extra.filter((e) => e.id !== id);
    });
  }

  upsertDebt(payload) {
    const ts = new Date().toISOString();
    const id = payload.id || generateUuid();
    const existing = this.state.debts.find((d) => d.id === id);
    const item = {
      id,
      name: payload.name !== undefined ? payload.name.trim() : (existing ? existing.name : ''),
      amount: round2(payload.amount !== undefined ? payload.amount : (existing ? existing.amount : 0)),
      is_mortgage: payload.is_mortgage !== undefined ? Boolean(payload.is_mortgage) : (existing ? existing.is_mortgage : false),
      sort_order: payload.sort_order !== undefined ? payload.sort_order : (existing ? existing.sort_order : this.state.debts.length + 1),
      is_active: payload.is_active !== undefined ? Boolean(payload.is_active) : (existing ? existing.is_active : true),
      note: payload.note !== undefined ? payload.note.trim() : (existing ? existing.note : ''),
      updated_at: ts,
    };

    if (existing) {
      Object.assign(existing, item);
    } else {
      this.state.debts.push(item);
    }
    this.state.debts.sort((a, b) => a.sort_order - b.sort_order);
    this.commitLocalMutation('upsertDebt', item, (db) => {
      const idx = db.debts.findIndex((d) => d.id === id);
      if (idx >= 0) db.debts[idx] = item; else db.debts.push(item);
    });
    return item;
  }

  deleteDebt(id) {
    this.state.debts = this.state.debts.filter((d) => d.id !== id);
    this.commitLocalMutation('deleteDebt', { id }, (db) => {
      db.debts = db.debts.filter((d) => d.id !== id);
    });
  }

  upsertTemplate(payload) {
    const id = payload.id || generateUuid();
    const existing = this.state.templates.find((t) => t.id === id);
    const item = {
      id,
      period: payload.period || (existing && existing.period) || '5-20',
      day: payload.day !== undefined ? payload.day : (existing ? existing.day : 5),
      title: payload.title !== undefined ? payload.title.trim() : (existing ? existing.title : ''),
      default_amount: round2(payload.default_amount !== undefined ? payload.default_amount : (existing ? existing.default_amount : 0)),
      sort_order: payload.sort_order !== undefined ? payload.sort_order : (existing ? existing.sort_order : this.state.templates.length + 1),
      is_active: payload.is_active !== undefined ? Boolean(payload.is_active) : (existing ? existing.is_active : true),
    };

    if (existing) {
      Object.assign(existing, item);
    } else {
      this.state.templates.push(item);
    }
    this.state.templates.sort((a, b) => (a.sort_order - b.sort_order) || (a.day - b.day));
    this.commitLocalMutation('upsertTemplate', item, (db) => {
      const idx = db.templates.findIndex((t) => t.id === id);
      if (idx >= 0) db.templates[idx] = item; else db.templates.push(item);
    });
    return item;
  }

  deleteTemplate(id) {
    this.state.templates = this.state.templates.filter((t) => t.id !== id);
    this.commitLocalMutation('deleteTemplate', { id }, (db) => {
      db.templates = db.templates.filter((t) => t.id !== id);
    });
  }

  commitLocalMutation(action, data, demoUpdater) {
    if (this.isDemo()) {
      const db = this.getDemoDb();
      demoUpdater(db);
      this.saveDemoDb(db);
      this.emit();
      return;
    }
    this.persistCache();
    this.emit();
    this.enqueueOp(action, data);
  }

  // --------------------------------------------------------------------------
  // Локальный Демо-режим (чтобы попробовать интерфейс до настройки сервера)
  // --------------------------------------------------------------------------

  getDemoDb() {
    let db = readJson(STORAGE_KEYS.DEMO, null);
    if (!db) {
      db = createDemoSeed();
      writeJson(STORAGE_KEYS.DEMO, db);
    }
    return db;
  }

  saveDemoDb(db) {
    writeJson(STORAGE_KEYS.DEMO, db);
  }

  resetDemo() {
    const db = createDemoSeed();
    this.saveDemoDb(db);
    this.loadDemoMonth(this.state.month);
    this.emit();
  }

  loadDemoMonth(month) {
    const db = this.getDemoDb();
    const prevMonth = shiftMonth(month, -1);
    this.state.debts = db.debts.slice();
    this.state.templates = db.templates.slice();
    this.state.regular = db.regular.filter((r) => r.month === month).sort((a, b) => (a.sort_order - b.sort_order) || (a.day - b.day));
    this.state.extra = db.extra.filter((e) => e.month === month);
    this.state.prevMonth = prevMonth;
    this.state.prevDraftsCount = db.extra.filter((e) => e.month === prevMonth && (e.period === 'draft' || e.amount === null) && e.status !== 'paid').length;
    this.state.cachedMonth = month;
    this.state.syncStatus = 'demo';
  }
}

export const store = new FinanceStore();

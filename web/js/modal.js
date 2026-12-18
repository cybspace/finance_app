/**
 * Модальное окно (Bottom Sheet) и Toast-уведомления.
 */

import { escapeHtml } from './calc.js';
import { haptic, setTelegramBackButton } from './telegram.js';

const backdrop = () => document.getElementById('modal-backdrop');
const sheet = () => document.getElementById('modal-sheet');
const toastContainer = () => document.getElementById('toast-container');

let currentCleanup = null;

export function openModal({ title, bodyHtml, onMount }) {
  closeModal();

  const bd = backdrop();
  const sh = sheet();
  sh.innerHTML = `
    <div class="modal-header">
      <h2 class="modal-title">${escapeHtml(title)}</h2>
      <button type="button" class="modal-close" data-modal-close aria-label="Закрыть">&times;</button>
    </div>
    <div class="modal-body">${bodyHtml}</div>
  `;

  bd.classList.remove('hidden');

  const onBackdropClick = (e) => {
    if (e.target === bd || e.target.closest('[data-modal-close]')) {
      closeModal();
    }
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') closeModal();
  };

  bd.addEventListener('click', onBackdropClick);
  document.addEventListener('keydown', onKeyDown);
  setTelegramBackButton(() => closeModal());

  currentCleanup = () => {
    bd.removeEventListener('click', onBackdropClick);
    document.removeEventListener('keydown', onKeyDown);
    setTelegramBackButton(null);
  };

  if (typeof onMount === 'function') {
    onMount(sh, closeModal);
  }
}

export function closeModal() {
  if (currentCleanup) {
    currentCleanup();
    currentCleanup = null;
  }
  const bd = backdrop();
  const sh = sheet();
  if (bd) bd.classList.add('hidden');
  if (sh) sh.innerHTML = '';
}

export function showToast(message, type = 'info', duration = 2600) {
  if (type === 'success') haptic('success');
  else if (type === 'error') haptic('error');

  const container = toastContainer();
  if (!container) return;

  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);

  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s';
    setTimeout(() => el.remove(), 220);
  }, duration);
}

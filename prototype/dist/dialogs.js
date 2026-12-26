// Reusable Option E in-app modal dialogs (replaces native confirm() and prompt()).
// Uses native <dialog> with modal backdrop, keyboard Escape/Enter support, >=40px tap targets,
// focus restoration to the trigger on close, and data-motion="off" safety.
import { machine } from './state-machine.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DIALOG = { open: { confirm: 'closing', cancel: 'closing', replace: 'replacing' }, closing: { closed: 'closed' }, replacing: { closed: 'closed' }, closed: {} };

let activeCancel = null;

function openDialog({ title, message = '', bodyHtml = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, onSubmit, focusSelector = '[data-dialog-confirm]' }) {
  return new Promise(resolve => {
    if (activeCancel) activeCancel(true);
    else document.querySelector('#pb-action-dialog')?.remove();
    const returnFocus = document.activeElement;
    const d = document.createElement('dialog');
    d.id = 'pb-action-dialog';
    d.className = 'saved-dialog pb-action-dialog';
    d.setAttribute('aria-labelledby', 'pb-dialog-title');
    if (message) d.setAttribute('aria-describedby', 'pb-dialog-desc');
    d.innerHTML = `<header>
      <h2 id="pb-dialog-title">${esc(title)}</h2>
      <button type="button" class="icon-button" data-dialog-cancel aria-label="Close dialog">✕</button>
    </header>
    ${message ? `<p id="pb-dialog-desc" class="pb-dialog-message">${esc(message)}</p>` : ''}
    <p class="saved-dialog-error" role="alert"></p>
    <form class="pb-dialog-form" novalidate>
      ${bodyHtml}
      <div class="pb-dialog-actions">
        <button type="button" class="button" data-dialog-cancel>${esc(cancelLabel)}</button>
        <button type="submit" class="button ${danger ? 'danger' : 'primary'}" data-dialog-confirm>${esc(confirmLabel)}</button>
      </div>
    </form>`;

    const dialogState = machine('open', DIALOG);
    let resultValue;
    const cancelFallback = onSubmit ? null : false;
    const finalize = (restoreFocus) => {
      if (activeCancel === cancelCurrent) activeCancel = null;
      d.remove();
      if (restoreFocus) {
        setTimeout(() => {
          if (returnFocus && returnFocus.isConnected && !returnFocus.disabled) {
            returnFocus.focus({ preventScroll: true });
          }
        }, 0);
      }
      resolve(resultValue);
    };
    const finish = (event, value) => {
      if (!dialogState.send(event)) return;
      resultValue = value;
      if (activeCancel === cancelCurrent) activeCancel = null;
      if (d.open) d.close();
      else {
        const restore = dialogState.is('closing');
        if (dialogState.send('closed')) finalize(restore);
      }
    };
    const cancelCurrent = (replacing = false) => finish(replacing ? 'replace' : 'cancel', cancelFallback);
    activeCancel = cancelCurrent;

    d.addEventListener('close', () => {
      if (dialogState.is('open')) {
        dialogState.send('cancel');
        resultValue = cancelFallback;
      }
      const restore = dialogState.is('closing');
      if (dialogState.send('closed')) finalize(restore);
    }, { once: true });

    d.addEventListener('cancel', e => {
      e.preventDefault();
      finish('cancel', cancelFallback);
    });

    d.addEventListener('click', e => {
      if (e.target.closest('[data-dialog-cancel]')) {
        finish('cancel', cancelFallback);
        return;
      }
      if (e.target === d) {
        const r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
          finish('cancel', cancelFallback);
        }
      }
    });

    d.querySelector('form').addEventListener('submit', e => {
      e.preventDefault();
      if (!onSubmit) {
        finish('confirm', true);
        return;
      }
      const errNode = d.querySelector('.saved-dialog-error');
      const out = onSubmit(d, errNode);
      if (out !== undefined) finish('confirm', out);
    });

    document.body.append(d);
    d.showModal();
    document.dispatchEvent(new Event('gridiron:overlay'));
    const focusEl = d.querySelector(focusSelector) || d.querySelector('[data-dialog-confirm]');
    focusEl?.focus({ preventScroll: true });
  });
}

export function openConfirmDialog({ title = 'Confirm action', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = {}) {
  return openDialog({ title, message, confirmLabel, cancelLabel, danger, focusSelector: '[data-dialog-confirm]' });
}

export function openPromptDialog({
  title = 'Enter details',
  message = '',
  label = 'Reason',
  placeholder = '',
  confirmLabel = 'Submit',
  cancelLabel = 'Cancel',
  required = true,
  maxLength = 500,
  initialValue = '',
} = {}) {
  const max = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 500;
  const bodyHtml = `<label class="pb-dialog-field">
    <span>${esc(label)}</span>
    <input type="text" name="value" value="${esc(initialValue)}" placeholder="${esc(placeholder)}" maxlength="${max}" autocomplete="off" ${required ? 'required' : ''}>
  </label>`;
  return openDialog({
    title,
    message,
    bodyHtml,
    confirmLabel,
    cancelLabel,
    focusSelector: 'input[name="value"]',
    onSubmit(dialog, errNode) {
      const input = dialog.querySelector('input[name="value"]');
      const value = (input?.value || '').trim();
      if (required && !value) {
        if (errNode) errNode.textContent = `Please enter ${label.toLowerCase()} before submitting.`;
        input?.focus({ preventScroll: true });
        return undefined;
      }
      if (errNode) errNode.textContent = '';
      return value;
    },
  });
}

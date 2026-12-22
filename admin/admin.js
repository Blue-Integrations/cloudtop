'use strict';

// The CSRF token and any new agent token live only in this page's memory and DOM.
const $ = (id) => document.getElementById(id);
let csrfToken = '';
let writable = false;
let busy = false;
let stale = true; // True until the list reflects the server; stays true if a refresh fails.

function show(text, kind = '') {
  $('message').textContent = text;
  $('message').className = 'notice ' + kind;
  $('message').hidden = !text;
}

// No changes while one is in progress, the list is stale, or a new token has not been saved.
function blocked() {
  return !writable || busy || stale || !$('tokenPanel').hidden;
}

function syncControls() {
  const locked = blocked();
  for (const button of document.querySelectorAll('#createButton, #agents button')) button.disabled = locked;
}

async function api(path, options = {}) {
  const response = await fetch('api/' + path, { credentials: 'same-origin', cache: 'no-store', ...options });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Request failed (HTTP ' + response.status + ')');
  return body;
}

function button(label, className, onClick) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.className = className;
  element.addEventListener('click', onClick);
  return element;
}

async function refresh() {
  const [session, list] = await Promise.all([api('session'), api('agents')]);
  csrfToken = session.csrfToken;
  writable = session.writable;
  stale = false;
  $('readOnly').textContent = writable ? '' : 'Changes are unavailable: ' + session.readOnlyReason + '.';
  $('readOnly').hidden = writable;
  $('who').textContent = ' · signed in as ' + session.user;
  $('count').textContent = '(' + list.agents.length + ')';
  $('empty').hidden = list.agents.length > 0;
  $('agents').replaceChildren(...list.agents.map(({ identity }) => {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = identity;
    item.append(name,
      button('Rotate token', '', () => rotate(identity)),
      button('Revoke', 'danger', () => revoke(identity)));
    return item;
  }));
  syncControls();
}

function confirmAction(title, text, action) {
  const dialog = $('confirmDialog');
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmOk').textContent = action;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true }));
}

// Returns true when the server accepted the change. Controls stay locked until the list is refreshed.
async function change(path, method, body, done) {
  if (blocked()) return false;
  busy = true;
  syncControls();
  show('');
  let text = done;
  let kind = '';
  let accepted = false;
  try {
    const result = await api(path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify(body || {}),
    });
    accepted = true;
    if (result.token) {
      $('tokenFor').textContent = 'Agent: ' + result.identity;
      $('token').textContent = result.token;
      $('tokenPanel').hidden = false;
    }
    if (result.warning) [text, kind] = [result.warning, 'warn'];
  } catch (error) {
    [text, kind] = [error.message, 'error'];
  }
  show(text, kind);
  stale = true;
  try {
    await refresh();
  } catch (error) {
    // Keep the outcome above; it may carry a durability warning.
    show(text + ' The list could not be refreshed (' + error.message + '). Reload the page before making more changes.', kind || 'warn');
  }
  busy = false;
  syncControls();
  return accepted;
}

async function rotate(identity) {
  if (blocked()) return;
  if (await confirmAction('Rotate token?', 'The current token for ' + identity + ' stops working immediately. Reports fail until the agent has the new token.', 'Rotate')) {
    await change('agents/' + encodeURIComponent(identity) + '/rotate', 'POST', null, 'Token rotated for ' + identity + '.');
  }
}

async function revoke(identity) {
  if (blocked()) return;
  if (await confirmAction('Revoke agent?', identity + ' can no longer report, and its last report is removed from the dashboard.', 'Revoke')) {
    await change('agents/' + encodeURIComponent(identity), 'DELETE', null, 'Revoked ' + identity + '.');
  }
}

function clearToken() {
  $('token').textContent = '';
  $('tokenFor').textContent = '';
  $('tokenPanel').hidden = true;
  syncControls();
}

$('confirmOk').addEventListener('click', () => $('confirmDialog').close('ok'));
$('confirmCancel').addEventListener('click', () => $('confirmDialog').close(''));
$('dismissToken').addEventListener('click', clearToken);
$('copyToken').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('token').textContent);
    show('Token copied.');
  } catch (_) {
    show('Copy is not available here. Select the token and copy it manually.', 'warn');
  }
});
$('createForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const identity = $('identity').value.trim();
  if (await change('agents', 'POST', { identity }, 'Registered ' + identity + '.')) $('identity').value = '';
});
// Do not keep a token in the back/forward cache.
window.addEventListener('pagehide', clearToken);

refresh().catch((error) => show('Could not load: ' + error.message, 'error'));

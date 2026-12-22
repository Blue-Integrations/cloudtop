'use strict';

// Behaviour of admin/admin.js against a minimal DOM stand-in and a controllable API.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'admin', name), 'utf8');

class Element {
  constructor() { Object.assign(this, { children: [], listeners: {}, textContent: '', value: '', hidden: false, disabled: false, opened: 0 }); }
  addEventListener(name, listener, options) { (this.listeners[name] ||= []).push({ listener, once: options?.once }); }
  emit(name) {
    const current = this.listeners[name] || [];
    this.listeners[name] = current.filter((entry) => !entry.once);
    for (const { listener } of current) listener({ preventDefault() {} });
  }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  showModal() { this.opened += 1; }
  close(value) { this.returnValue = value; this.emit('close'); }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function page({ writable = true } = {}) {
  const elements = Object.fromEntries([...read('index.html').matchAll(/id="([^"]+)"/g)].map((m) => [m[1], new Element()]));
  elements.tokenPanel.hidden = true;
  elements.createButton.disabled = true;
  const requests = [];
  vm.runInNewContext(read('admin.js'), {
    document: {
      getElementById: (id) => elements[id],
      createElement: () => new Element(),
      querySelectorAll: () => [elements.createButton, ...elements.agents.children.flatMap((item) => item.children.slice(1))],
    },
    window: new Element(),
    navigator: {},
    fetch: (url, options = {}) => new Promise((resolve, reject) => {
      requests.push({ url, method: options.method || 'GET', reply: (body, status = 200) => resolve({ ok: status < 400, status, json: async () => body }), fail: () => reject(new Error('offline')) });
    }),
  });
  const ui = {
    elements,
    mutations: () => requests.filter((r) => r.method !== 'GET'),
    buttons: () => [elements.createButton, ...elements.agents.children.flatMap((item) => item.children.slice(1))],
    locked: () => ui.buttons().every((b) => b.disabled),
    submit: async (identity) => { elements.identity.value = identity; elements.createForm.emit('submit'); await settle(); },
    click: async (element) => { element.emit('click'); await settle(); },
    async refreshed(agents = ['web-01']) {
      const [session, list] = requests.filter((r) => r.method === 'GET').slice(-2);
      session.reply({ user: 'admin', csrfToken: 'csrf', writable, readOnlyReason: 'test' });
      list.reply({ agents: agents.map((identity) => ({ identity })) });
      await settle();
    },
    async failRefresh() {
      for (const request of requests.filter((r) => r.method === 'GET').slice(-2)) request.fail();
      await settle();
    },
  };
  return ui;
}

test('controls stay locked until the mutation and the following refresh both finish', async () => {
  const ui = await page();
  assert.equal(ui.locked(), true);
  await ui.submit('early');
  assert.equal(ui.mutations().length, 0);
  await ui.refreshed();
  assert.equal(ui.buttons().some((b) => b.disabled), false);

  await ui.submit('db-01');
  assert.equal(ui.locked(), true);
  await ui.submit('db-02');
  assert.equal(ui.mutations().length, 1);
  ui.mutations()[0].reply({ identity: 'db-01', revoked: true });
  await settle();
  // The mutation has finished but the refresh has not.
  assert.equal(ui.locked(), true);
  await ui.submit('db-02');
  await ui.click(ui.buttons()[1]);
  assert.equal(ui.mutations().length, 1);
  assert.equal(ui.elements.confirmDialog.opened, 0);
  await ui.refreshed(['web-01', 'db-01']);
  assert.equal(ui.buttons().some((b) => b.disabled), false);
});

test('an unsaved token blocks form and button handlers and keeps the typed identity', async () => {
  const ui = await page();
  await ui.refreshed();
  await ui.submit('db-01');
  ui.mutations()[0].reply({ identity: 'db-01', token: 'new-token' }, 201);
  await settle();
  await ui.refreshed(['db-01', 'web-01']);
  assert.equal(ui.elements.token.textContent, 'new-token');
  assert.equal(ui.locked(), true);
  await ui.submit('db-02');
  await ui.click(ui.buttons()[1]);
  await ui.click(ui.buttons()[2]);
  assert.equal(ui.mutations().length, 1);
  assert.equal(ui.elements.confirmDialog.opened, 0);
  assert.equal(ui.elements.identity.value, 'db-02');
  await ui.click(ui.elements.dismissToken);
  assert.equal(ui.elements.token.textContent, '');
  assert.equal(ui.buttons().some((b) => b.disabled), false);
});

test('a failed refresh keeps controls locked and preserves the token and durability warning', async () => {
  const ui = await page();
  await ui.refreshed();
  await ui.click(ui.buttons()[1]);
  await ui.click(ui.elements.confirmOk);
  ui.mutations()[0].reply({ identity: 'web-01', token: 'rotated-token', warning: 'Not confirmed as durable.' });
  await settle();
  await ui.failRefresh();
  assert.equal(ui.elements.token.textContent, 'rotated-token');
  assert.match(ui.elements.message.textContent, /^Not confirmed as durable\..*could not be refreshed/);
  await ui.click(ui.elements.dismissToken);
  assert.equal(ui.locked(), true);
  await ui.submit('db-02');
  await ui.click(ui.buttons()[2]);
  assert.equal(ui.mutations().length, 1);
});

test('a read-only registry blocks the handlers themselves', async () => {
  const ui = await page({ writable: false });
  await ui.refreshed();
  await ui.submit('db-01');
  await ui.click(ui.buttons()[1]);
  await ui.click(ui.buttons()[2]);
  assert.equal(ui.mutations().length, 0);
  assert.equal(ui.elements.confirmDialog.opened, 0);
  assert.equal(ui.elements.readOnly.hidden, false);
});

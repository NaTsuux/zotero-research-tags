const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const M = require('../src/metadata');

const title = "Dos and Don'ts of Machine Learning in Computer Security";
function harness(initial = {}) {
  const fields = { title, date: '2020-10-19', repository: 'arXiv', DOI: '10.48550/arXiv.2010.09470',
    url: 'https://arxiv.org/abs/2010.09470', ...initial };
  const item = {
    id: 1, libraryID: 1, itemTypeID: 'preprint', deleted: false, saves: 0,
    creators: [{ firstName: 'Daniel', lastName: 'Arp', creatorType: 'author' }],
    isRegularItem: () => true, getField: key => fields[key] || '',
    getCreators() { return this.creators; }, setCreators(value) { this.creators = value; },
    setField(key, value) { fields[key] = value; }, setType(type) { this.itemTypeID = type; },
    async saveTx() { this.saves++; }, async reload() {}, getAttachments: () => []
  };
  const app = { pref: 'test.', alive: true, suppress: new Set(), metadataRecords: {}, itemKey: () => '1/key',
    resolve: async () => ({ items: [item] }), persist: async () => {}, classify: async () => {} };
  const Zotero = {
    Prefs: { get: () => undefined }, Libraries: { get: () => ({ editable: true }) },
    ItemTypes: { getName: value => value, getID: value => value },
    ItemFields: { getID: value => value, isValidForType: () => true },
    Items: { getAsync: async () => item }, logError() {},
    Promise: { delay: ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref(); }) }
  };
  const context = vm.createContext({ ResearchTagsMeta: M, Zotero, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(require.resolve('../src/metadata-main.js'), 'utf8'), context);
  const runtime = new context.ResearchTagsMetadata(app);
  return { runtime, app, item, fields };
}
function published() {
  return M.fromTranslator({ itemType: 'conferencePaper', title, date: '2022-08',
    proceedingsTitle: '31st USENIX Security Symposium (USENIX Security 22)', publisher: 'USENIX Association',
    pages: '3971-3988', ISBN: '978-1-939133-31-1',
    creators: [{ firstName: 'Daniel', lastName: 'Arp', creatorType: 'author' }],
    url: 'https://www.usenix.org/conference/usenixsecurity22/presentation/arp' });
}

test('runtime upgrades arXiv to DOI-less published metadata and undo restores the original', async () => {
  const { runtime, app, item, fields } = harness();
  runtime.resolve = async () => ({ record: published(), source: 'url', confidence: 'fuzzy', similarity: 1, status: 'matched' });
  const result = await runtime.repairItem(item, { force: true });
  assert.equal(result.status, 'applied');
  assert.equal(item.itemTypeID, 'conferencePaper');
  assert.equal(fields.date, '2022-08');
  assert.equal(fields.DOI, '');
  assert.equal(fields.ISBN, '978-1-939133-31-1');
  assert.equal(fields.pages, '3971-3988');
  assert.match(fields.proceedingsTitle, /USENIX/);
  assert.equal(app.suppress.size, 0);
  await runtime.undoItem('1/key');
  assert.equal(item.itemTypeID, 'preprint');
  assert.equal(fields.date, '2020-10-19');
  assert.equal(fields.DOI, '10.48550/arXiv.2010.09470');
  assert.equal(fields.url, 'https://arxiv.org/abs/2010.09470');
});

test('runtime retains undo after an unchanged forced recheck', async () => {
  const { runtime, app, item, fields } = harness();
  runtime.resolve = async () => ({ record: published(), source: 'url', confidence: 'fuzzy', similarity: 1 });
  await runtime.repairItem(item, { force: true });
  await runtime.repairItem(item, { force: true });
  assert.ok(app.metadataRecords['1/key'].snapshot);
  await runtime.undoItem('1/key');
  assert.equal(fields.date, '2020-10-19');
});

test('runtime reports failed lookup as an error and retries unchanged items after backoff', async () => {
  const { runtime, app, item } = harness();
  let attempts = 0;
  runtime.resolve = async () => { attempts++; return { record: null, status: 'error', reason: 'rate-limited' }; };
  assert.equal((await runtime.repairItem(item)).status, 'error');
  assert.equal(app.metadataRecords['1/key'].status, 'error');
  assert.equal((await runtime.repairItem(item)).status, 'unchanged');
  app.metadataRecords['1/key'].checkedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  assert.equal((await runtime.repairItem(item)).status, 'error');
  assert.equal(attempts, 2);
});

test('runtime does not overwrite existing fields from a title-only match', async () => {
  const { runtime, item, fields } = harness({ title: 'A precise original title', date: '2020', DOI: '' });
  runtime.resolve = async () => ({ record: published(), source: 'query', confidence: 'title-only', overwrite: false });
  await runtime.repairItem(item, { force: true });
  assert.equal(fields.title, 'A precise original title');
  assert.equal(fields.date, '2020');
  assert.equal(item.itemTypeID, 'preprint');
});

test('runtime never writes a lookup that completes after its batch timeout', async () => {
  const { runtime, item } = harness();
  runtime.itemTimeoutMs = 5;
  runtime.resolve = async () => {
    await new Promise(resolve => setTimeout(resolve, 30));
    return { record: published(), source: 'url', confidence: 'fuzzy', similarity: 1 };
  };
  const result = await runtime.repair([item.id]);
  assert.equal(result.errors, 1);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(item.saves, 0);
  assert.equal(item.itemTypeID, 'preprint');
});

test('runtime preserves edits made while metadata lookup is pending', async () => {
  const { runtime, item, fields } = harness();
  runtime.resolve = async () => {
    fields.title = 'Title edited by the user during lookup';
    return { record: published(), source: 'url', confidence: 'fuzzy', similarity: 1 };
  };
  const result = await runtime.repairItem(item, { force: true });
  assert.notEqual(result.status, 'applied');
  assert.equal(fields.title, 'Title edited by the user during lookup');
  assert.equal(item.saves, 0);
});

test('runtime honors a metadata lock set while lookup is pending', async () => {
  const { runtime, app, item } = harness();
  runtime.resolve = async () => {
    app.metadataRecords['1/key'] = { locked: true };
    return { record: published(), source: 'url', confidence: 'fuzzy', similarity: 1 };
  };
  const result = await runtime.repairItem(item, { force: true });
  assert.notEqual(result.status, 'applied');
  assert.equal(app.metadataRecords['1/key'].locked, true);
  assert.equal(item.saves, 0);
});

test('runtime clears arXiv DOI in Extra while preserving notes and restores Extra exactly on undo', async () => {
  const originalExtra = 'My own research notes\nDOI: 10.48550/arXiv.2010.09470\narXiv: 2010.09470\nKeep this line';
  const { runtime, item, fields } = harness({ DOI: '', extra: originalExtra });
  assert.equal(runtime.readItem(item).doi, '10.48550/arXiv.2010.09470');
  runtime.resolve = async () => ({ record: published(), source: 'url', confidence: 'fuzzy', similarity: 1 });
  assert.equal((await runtime.repairItem(item, { force: true })).status, 'applied');
  assert.doesNotMatch(fields.extra, /^DOI:/m);
  assert.match(fields.extra, /My own research notes/);
  assert.match(fields.extra, /arXiv: 2010.09470/);
  assert.match(fields.extra, /Keep this line/);
  await runtime.undoItem('1/key');
  assert.equal(fields.extra, originalExtra);
});

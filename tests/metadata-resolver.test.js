const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const meta = require('../src/metadata');
const title = "Dos and Don'ts of Machine Learning in Computer Security";
const creators = [{ firstName: 'Daniel', lastName: 'Arp', creatorType: 'author' }];
const preprint = { itemType: 'preprint', title, creators, date: '2020-10-19', container: 'arXiv', doi: '10.48550/arXiv.2010.09470', url: 'https://arxiv.org/abs/2010.09470' };
const formal = { itemType: 'conferencePaper', title, creators, date: '2022', container: 'USENIX Security', pages: '3971-3988', url: 'https://www.usenix.org/conference/usenixsecurity22/presentation/arp' };
function runtime(current = preprint) {
  const context = { ResearchTagsMeta: meta, Zotero: { Prefs: { get() {} }, logError() {}, HTTP: {}, Promise: { delay: async () => {} } } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/metadata-main'), 'utf8'), context);
  const r = new context.ResearchTagsMetadata({ pref: 'test.' });
  r.withTimeout = async p => p;
  r.readItem = () => current;
  r.identifiers = async () => ({ arXiv: '2010.09470' });
  r.arxivPublishedDOI = async () => '';
  r.resolveByIdentifier = async () => preprint;
  r.resolveByURL = async () => null;
  for (const name of ['crossref', 'openalex', 'semanticScholar', 'openReview', 'dblp', 'usenix']) r[name] = async () => [];
  r.sources = () => ['crossref', 'openalex', 'semanticscholar', 'openreview', 'dblp'];
  return { r, context, item: { getField: () => '' } };
}
test('arXiv identifier does not prevent published DBLP discovery and publisher enrichment', async () => {
  const { r, item } = runtime();
  r.dblp = async () => [formal];
  r.usenix = async () => [{ ...formal, container: '31st USENIX Security Symposium (USENIX Security 22)', date: '2022-08', publisher: 'USENIX Association', isbn: '978-1-939133-31-1' }];
  const result = await r.resolve(item);
  assert.equal(result.record.itemType, 'conferencePaper');
  assert.equal(result.record.date, '2022-08');
  assert.equal(result.record.publisher, 'USENIX Association');
  assert.equal(result.record.doi, '');
  assert.equal(result.version, 'published');
});
test('identifier error continues title discovery and marks partial retrieval', async () => {
  const { r, item } = runtime();
  r.resolveByIdentifier = async () => { throw new Error('offline'); };
  r.dblp = async () => [formal];
  const result = await r.resolve(item);
  assert.equal(result.record.itemType, 'conferencePaper');
  assert.equal(result.searchIncomplete, true);
});
test('no formal candidate leaves an arXiv preprint with its original date', async () => {
  const { r, item } = runtime();
  const result = await r.resolve(item);
  assert.equal(result.record.itemType, 'preprint');
  assert.equal(result.record.date, '2020-10-19');
  assert.equal(result.version, 'preprint');
});
test('OpenAlex location venue hints trigger official search even with DBLP unavailable', async () => {
  const { r, item } = runtime();
  let searched = false;
  r.dblp = async () => { throw new Error('bot challenge'); };
  r.openalex = async () => [{ ...preprint, publicationHints: ['USENIX Security Symposium'] }];
  r.usenix = async () => { searched = true; return [{ ...formal, date: '2022-08' }]; };
  const result = await r.resolve(item);
  assert.equal(searched, true);
  assert.equal(result.record.date, '2022-08');
});
test('uncorroborated title-only match propagates non-overwrite confidence', async () => {
  const { r, item } = runtime({ itemType: 'document', title, creators: [] });
  r.identifiers = async () => ({});
  r.dblp = async () => [formal];
  const result = await r.resolve(item);
  assert.equal(result.confidence, 'title-only');
  assert.equal(result.overwrite, false);
});
test('all sources failing differs from a completed empty search', async () => {
  const { r, item } = runtime();
  r.identifiers = async () => ({});
  r.crossref = async () => { throw new Error('HTTP 503'); };
  assert.equal((await r.resolve(item)).status, 'error');
  r.crossref = async () => [];
  assert.equal((await r.resolve(item)).status, 'no-match');
});
test('USENIX embedded BibTeX preserves publication month, ISBN, publisher and place', () => {
  const { r } = runtime();
  const values = { citation_title: title, citation_conference_title: formal.container, citation_isbn: '978-1-939133-31-1' };
  const doc = {
    querySelector(selector) {
      if (selector === '.bibtex-text-entry') return { textContent: '@inproceedings {277204,\nbooktitle = {31st USENIX Security Symposium (USENIX Security 22)},\nyear = {2022},\nisbn = {978-1-939133-31-1},\naddress = {Boston, MA},\npages = {3971--3988},\npublisher = {USENIX Association},\nmonth = aug\n}' };
      return { getAttribute: () => values[selector.match(/name="([^"]+)"/)[1]] || '' };
    },
    querySelectorAll() { return [{ getAttribute: () => 'Daniel Arp' }]; }
  };
  const record = r.usenixRecord(doc, formal.url);
  assert.equal(record.date, '2022-08');
  assert.equal(record.pages, '3971-3988');
  assert.equal(record.publisher, 'USENIX Association');
  assert.equal(record.place, 'Boston, MA');
  assert.equal(record.isbn, '978-1-939133-31-1');
});
test('HTTP failures are errors, not empty results', async () => {
  const { r, context } = runtime();
  context.Zotero.HTTP.request = async () => ({ status: 503 });
  await assert.rejects(r.httpJson('https://example.org'), /HTTP 503/);
  context.Zotero.HTTP.request = async () => ({ status: 404 });
  assert.equal(await r.httpJson('https://example.org'), null);
});
test('invalid JSON (bot challenge) is reported without reading XHR responseText', async () => {
  const { r, context } = runtime();
  context.Zotero.HTTP.request = async () => ({ status: 200, response: null, get responseText() { throw new Error('InvalidStateError'); } });
  await assert.rejects(r.httpJson('https://example.org'), /JSON/);
});

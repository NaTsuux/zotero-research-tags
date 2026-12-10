'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/metadata');
const title = "Dos and Don'ts of Machine Learning in Computer Security";
const preprint = { itemType: 'preprint', title, creators: [{ firstName: 'Daniel', lastName: 'Arp' }], container: 'arXiv', date: '2020-10-19', doi: '10.48550/arXiv.2010.09470', url: 'https://arxiv.org/abs/2010.09470', pages: '1-20' };
const published = { itemType: 'conferencePaper', title, creators: preprint.creators, container: '31st USENIX Security Symposium (USENIX Security 22)', date: '2022-08', pages: '3971-3988', publisher: 'USENIX Association', isbn: '978-1-939133-31-1', url: 'https://www.usenix.org/conference/usenixsecurity22/presentation/arp' };
test('formal DOI-less USENIX publication wins over exact arXiv DOI', () => {
  const result = M.selectCandidate(preprint, [{ record: preprint, source: 'arxiv' }, { record: published, source: 'publisher' }]);
  assert.equal(result.accepted, true);
  assert.equal(result.best.source, 'publisher');
  const merged = M.mergeSources(result.same).record;
  assert.equal(merged.date, '2022-08');
  assert.equal(merged.doi, '');
  assert.equal(merged.isbn, published.isbn);
  const plan = M.merge(preprint, merged, { overwrite: true, guardPreprint: true });
  assert.equal(plan.fields.doi.proposed, '');
  assert.ok(plan.apply.includes('doi'));
  assert.equal(plan.fields.itemType.proposed, 'conferencePaper');
});
test('author disagreement cannot be rescued by identical title and year', () => {
  const wrong = { ...published, creators: [{ lastName: 'SomeoneElse' }], date: preprint.date };
  assert.equal(M.accept(preprint, wrong).ok, false);
  const result = M.selectCandidate(preprint, [{ record: wrong }, { record: preprint }]);
  assert.equal(result.best.record, preprint);
});
test('conference publication is not automatically replaced by journal extension', () => {
  const journal = { ...published, itemType: 'journalArticle', container: 'Security Journal', doi: '10.1234/extension', date: '2024', volume: '99' };
  assert.equal(M.accept(published, journal).ok, false);
  const result = M.mergeSources([{ record: published, source: 'publisher' }, { record: journal, source: 'crossref' }]);
  assert.equal(result.record.volume, '');
  assert.equal(result.record.doi, '');
});
test('preprint-only result stays a preprint and never invents publication metadata', () => {
  const result = M.selectCandidate(preprint, [{ record: preprint, source: 'arxiv' }]);
  assert.equal(result.accepted, true);
  assert.equal(M.mergeSources(result.same).record.itemType, 'preprint');
});
test('upgrade clears absent date and URL but ordinary merge does not clear', () => {
  const candidate = { ...published, date: '', url: '', pages: '' };
  const upgrade = M.merge(preprint, candidate, { overwrite: true });
  for (const key of ['date', 'url', 'pages', 'doi']) assert.equal(upgrade.fields[key].proposed, '');
  const ordinary = M.merge(published, candidate, { overwrite: true });
  assert.equal(ordinary.fields.date, undefined);
});
test('Crossref uses publication dates, preserves precision and maps ISBN', () => {
  const item = { type: 'proceedings-article', title: [title], 'published-online': { 'date-parts': [[2022, 8]] }, issued: { 'date-parts': [[2022]] }, ISBN: [published.isbn] };
  assert.equal(M.fromCrossref(item).date, '2022-08');
  assert.equal(M.fromCrossref(item).isbn, published.isbn);
  assert.equal(M.fromCrossref({ created: { 'date-parts': [[2025, 1, 2]] } }).date, '');
});
test('DBLP maps DOI-less conference record and disambiguated authors', () => {
  const result = M.fromDBLP({ type: 'Conference and Workshop Papers', title, venue: 'USENIX Security Symposium', year: '2022', pages: '3971-3988', authors: { author: [{ text: 'Daniel Arp 0001' }] }, ee: published.url });
  assert.equal(result.itemType, 'conferencePaper');
  assert.equal(result.creators[0].lastName, 'Arp');
  assert.equal(result.url, published.url);
  assert.equal(result.doi, '');
});
test('aggregate arXiv identifiers do not leak into formal normalized records', () => {
  const result = M.normalizeRecord({ ...published, doi: preprint.doi, url: preprint.url });
  assert.equal(result.doi, '');
  assert.equal(result.url, '');
});
test('OpenReview submission and upload timestamp are not evidence of publication', () => {
  const raw = { cdate: Date.UTC(2021, 1, 1), content: { title: { value: title }, venue: { value: 'Submitted to ICLR 2022' } } };
  assert.equal(M.fromOpenReview(raw).itemType, 'preprint');
  raw.content.venue.value = 'ICLR 2022';
  assert.equal(M.fromOpenReview(raw).date, '2022');
});
test('publisher venue expansion remains the same publication as DBLP abbreviation', () => {
  assert.equal(M.samePublication(published, { ...published, container: 'USENIX Security', url: '' }), true);
});
test('title-only upgrade cannot mix formal venue with retained preprint identity', () => {
  const plan = M.merge({ itemType: 'preprint', title, container: 'arXiv' }, published, { overwrite: false });
  for (const key of ['itemType', 'date', 'container', 'publisher', 'url', 'isbn']) assert.ok(!plan.apply.includes(key));
});
test('distinct formal matches require review while publisher enrichments take priority', () => {
  const dblp = { ...published, container: 'USENIX Security', date: '2022' };
  const candidates = [{ record: dblp, source: 'dblp' }, { record: published, source: 'publisher' }];
  assert.equal(M.selectCandidate(preprint, candidates).best.source, 'publisher');
  candidates.push({ record: { ...published, itemType: 'journalArticle', container: 'Another Journal' }, source: 'crossref' });
  const result = M.selectCandidate(preprint, candidates);
  assert.equal(result.ambiguous, true);
  assert.equal(result.accepted, false);
});
test('single shared collaborator is insufficient for matching large author lists', () => {
  const authors = names => names.map(lastName => ({ lastName }));
  assert.equal(M.authorMatch(authors(['A','B','C','D']), authors(['X','Y','C','Z'])), false);
  assert.equal(M.authorMatch(authors(['A','B','C','D']), authors(['A','X','Y','Z'])), false);
  assert.equal(M.authorMatch(authors(['A','B','C']), authors(['A','B','D'])), true);
});
test('OpenAlex chooses published venue over repository and avoids preprint date', () => {
  const raw = { type: 'article', title, publication_date: '2020-10-19', primary_location: { source: { type: 'repository', display_name: 'arXiv' } }, locations: [{ source: { type: 'conference', display_name: 'USENIX Security' }, version: 'publishedVersion', landing_page_url: published.url }] };
  const result = M.fromOpenAlex(raw);
  assert.equal(result.itemType, 'conferencePaper');
  assert.equal(result.container, 'USENIX Security');
  assert.equal(result.date, '');
  assert.equal(result.url, published.url);
  raw.locations = [];
  assert.equal(M.fromOpenAlex(raw).itemType, 'preprint');
});
test('Semantic Scholar maps venue string, journal details and arXiv-only records', () => {
  const record = M.fromSemanticScholar({ title, venue: 'Security Journal', journal: { volume: '12', pages: '20–30' } });
  assert.equal(record.container, 'Security Journal');
  assert.equal(record.volume, '12');
  assert.equal(record.pages, '20-30');
  const arxiv = M.fromSemanticScholar({ title, externalIds: { ArXiv: '2010.09470' } });
  assert.equal(arxiv.itemType, 'preprint');
  assert.equal(arxiv.url, preprint.url);
});
test('translator recovers DOI from Extra', () => {
  assert.equal(M.fromTranslator({ title, extra: 'Other: value\nDOI: 10.1234/example' }).doi, '10.1234/example');
});
test('confirmed formal recheck cleans legacy arXiv identifiers without discarding other fields', () => {
  const legacy = { ...published, doi: preprint.doi, url: preprint.url };
  const candidate = { ...published, doi: '', url: '' };
  const plan = M.merge(legacy, candidate, { overwrite: true });
  assert.equal(plan.fields.doi.proposed, '');
  assert.equal(plan.fields.url.proposed, '');
  assert.equal(plan.fields.date, undefined);
});
test('explicit arXiv DOI relation tolerates changed title only with author evidence', () => {
  const changed = { ...published, title: 'Pitfalls of machine learning for computer security' };
  assert.equal(M.accept(preprint, changed).ok, false);
  const linked = M.selectCandidate(preprint, [{ record: changed, source: 'arxiv-link', linkedIdentifier: true }]);
  assert.equal(linked.accepted, true);
  assert.equal(linked.best.verdict.confidence, 'identifier-link');
  assert.equal(M.accept(preprint, { ...changed, creators: [] }, { linkedIdentifier: true }).ok, false);
});

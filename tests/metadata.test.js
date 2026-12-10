const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/metadata');

test('date normalization handles common bibliographic forms', () => {
  assert.equal(M.normalizeDate('2019-05-02'), '2019-05-02');
  assert.equal(M.normalizeDate('2019/5/2'), '2019-05-02');
  assert.equal(M.normalizeDate('2 May 2019'), '2019-05-02');
  assert.equal(M.normalizeDate('May 2, 2019'), '2019-05-02');
  assert.equal(M.normalizeDate('May 2019'), '2019-05');
  assert.equal(M.normalizeDate('2019'), '2019');
  assert.equal(M.normalizeDate('in press'), 'in press');
});
test('date normalization strips time and keeps the coarsest available precision', () => {
  assert.equal(M.normalizeDate('2026-09-01T12:34:56Z'), '2026-09-01');
  assert.equal(M.normalizeDate('2026-09-01T00:00:00.000Z'), '2026-09-01');
  assert.equal(M.normalizeDate('2026-09-01 12:34:56'), '2026-09-01');
  assert.equal(M.normalizeDate('2026-09'), '2026-09');
  assert.equal(M.normalizeDate('2026'), '2026');
  assert.equal(M.normalizeDate('20260901'), '2026-09-01');
});
test('scalar normalization cleans pages, DOI, serials, ISSN and language', () => {
  assert.equal(M.normalizePages('1 – 13'), '1-13');
  assert.equal(M.normalizePages('1--13'), '1-13');
  assert.equal(M.cleanDOI('https://doi.org/10.1145/3290605.3300233'), '10.1145/3290605.3300233');
  assert.equal(M.cleanDOI('doi: 10.1109/TIFS.2020.3036846.'), '10.1109/TIFS.2020.3036846');
  assert.equal(M.normalizeSerial('Vol. 12'), '12');
  assert.equal(M.normalizeSerial('#3'), '3');
  assert.equal(M.normalizeISSN('1556603x'), '1556-603X');
  assert.equal(M.normalizeLanguage('EN_us'), 'en-us');
});
test('creators normalize field modes and drop empties', () => {
  assert.deepEqual(M.normalizeCreators([{ firstName: 'Saleema', lastName: 'Amershi', creatorType: 'author' }, null, { name: 'ACM SIGCHI' }]),
    [{ firstName: 'Saleema', lastName: 'Amershi', creatorType: 'author' }, { firstName: '', lastName: 'ACM SIGCHI', creatorType: 'author', fieldMode: 1 }]);
});
test('completeness scores the seven core fields per item type', () => {
  const full = { itemType: 'conferencePaper', title: 'x', creators: [{ lastName: 'A' }], date: '2019', container: 'CHI', publisher: 'ACM', place: 'Glasgow', doi: '10.1/x' };
  assert.equal(M.completeness(full).score, 1);
  const thin = M.completeness({ itemType: 'journalArticle', title: 'x', creators: [], date: '', container: 'TIFS', publisher: '', place: '', doi: '' });
  assert.ok(thin.score < 1);
  assert.deepEqual(thin.missing.sort(), ['creators', 'date', 'doi', 'place', 'publisher']);
});
test('field mapping resolves container and publisher per type', () => {
  assert.equal(M.fieldFor('container', 'journalArticle'), 'publicationTitle');
  assert.equal(M.fieldFor('container', 'conferencePaper'), 'proceedingsTitle');
  assert.equal(M.fieldFor('publisher', 'report'), 'institution');
  assert.equal(M.fieldFor('publisher', 'thesis'), 'university');
  assert.equal(M.fieldFor('doi', 'journalArticle'), 'DOI');
  assert.equal(M.fieldFor('pages', 'journalArticle'), 'pages');
});
test('accept trusts an exact DOI and rejects uncorroborated fuzzy matches', () => {
  const current = { title: 'Guidelines for Human-AI Interaction', creators: [{ lastName: 'Amershi' }], date: '2019', doi: '10.1145/3290605.3300233' };
  assert.equal(M.accept(current, { doi: '10.1145/3290605.3300233', title: 'different' }).confidence, 'identifier');
  const wrong = M.accept(current, { title: 'A totally different paper about databases', creators: [{ lastName: 'Smith' }], date: '2001' });
  assert.equal(wrong.ok, false);
});
test('accept allows fuzzy overwrite only with author or year corroboration', () => {
  const current = { title: 'Guidelines for Human-AI Interaction', creators: [{ lastName: 'Amershi' }], date: '2019' };
  const candidate = { title: 'Guidelines for Human-AI Interaction', creators: [{ lastName: 'Amershi' }], date: '2019-05-02' };
  const verdict = M.accept(current, candidate);
  assert.equal(verdict.ok, true); assert.equal(verdict.overwrite, true); assert.equal(verdict.confidence, 'fuzzy');
});
test('accept falls back to title-only fill when current has no authors or year', () => {
  const current = { title: 'Attention Is All You Need', creators: [], date: '' };
  const candidate = { title: 'Attention is all you need', creators: [{ lastName: 'Vaswani' }], date: '2017', doi: '10.5555/x' };
  const verdict = M.accept(current, candidate);
  assert.equal(verdict.ok, true); assert.equal(verdict.confidence, 'title-only'); assert.equal(verdict.overwrite, false);
});
test('merge never blanks and splits fill from overwrite', () => {
  const current = { itemType: 'journalArticle', title: 'T', creators: [], date: '2019', container: 'Old', publisher: '', place: '', doi: '' };
  const candidate = { itemType: 'journalArticle', title: 'T', creators: [{ lastName: 'A' }], date: '2019-05-02', container: 'New', publisher: 'ACM', place: '', doi: '' };
  const plan = M.merge(current, candidate, { overwrite: false });
  assert.deepEqual(plan.apply.sort(), ['creators', 'publisher']);
  assert.deepEqual(plan.skipped, ['date', 'container']);
  assert.ok(!plan.apply.includes('place'), 'empty candidate never proposed');
  const overwrite = M.merge(current, candidate, { overwrite: true });
  assert.ok(overwrite.apply.includes('container') && overwrite.apply.includes('date'));
});
test('crossref mapping produces a normalized record', () => {
  const record = M.fromCrossref({ type: 'proceedings-article', title: ['Guidelines for Human-AI Interaction'],
    author: [{ given: 'Saleema', family: 'Amershi' }], issued: { 'date-parts': [[2019, 5, 2]] },
    'container-title': ['Proceedings of CHI'], publisher: 'ACM', 'publisher-location': 'New York', DOI: 'https://doi.org/10.1145/3290605.3300233', page: '1-13' });
  assert.equal(record.itemType, 'conferencePaper');
  assert.equal(record.date, '2019-05-02');
  assert.equal(record.doi, '10.1145/3290605.3300233');
  assert.equal(record.pages, '1-13');
  assert.equal(record.creators[0].lastName, 'Amershi');
});
test('openalex, semantic scholar and openreview mappings', () => {
  const oa = M.fromOpenAlex({ type: 'conference-paper', display_name: 'T', doi: 'https://doi.org/10.1/x',
    publication_year: 2019, publication_date: '2019-04-29', authorships: [{ author: { display_name: 'Saleema Amershi' } }],
    primary_location: { source: { display_name: 'CHI' } } });
  assert.equal(oa.itemType, 'conferencePaper'); assert.equal(oa.date, '2019-04-29'); assert.equal(oa.container, 'CHI');
  const s2 = M.fromSemanticScholar({ title: 'T', year: 2019, publicationDate: '2019-05-02', externalIds: { DOI: '10.1/x' },
    publicationVenue: { name: 'CHI', type: 'conference' }, authors: [{ name: 'Saleema Amershi' }] });
  assert.equal(s2.itemType, 'conferencePaper'); assert.equal(s2.doi, '10.1/x');
  const or = M.fromOpenReview({ forum: 'abc', cdate: Date.UTC(2019, 4, 2), content: { title: { value: 'T' }, authors: { value: ['Saleema Amershi'] }, venue: { value: 'ICLR 2019' } } });
  assert.equal(or.itemType, 'conferencePaper'); assert.equal(or.container, 'ICLR 2019'); assert.equal(or.url, 'https://openreview.net/forum?id=abc');
});
test('selectCandidate ranks by DOI then title similarity and enforces a floor', () => {
  const current = { title: "Dos and Don'ts of Machine Learning in Computer Security", doi: '' };
  const wrong = { title: 'A Survey of Relational Database Systems', doi: '' };
  const right = { title: "Dos and don'ts of machine learning in computer security", doi: '' };
  const pick = M.selectCandidate(current, [{ record: wrong, source: 'crossref' }, { record: right, source: 'openalex' }], { floor: 0.7 });
  assert.equal(pick.best.record.title, right.title);
  assert.equal(pick.accepted, true);
  assert.deepEqual(pick.same.map(s => s.source), ['openalex']);
  const low = M.selectCandidate(current, [{ record: wrong, source: 'crossref' }], { floor: 0.7 });
  assert.equal(low.accepted, false);
  assert.ok(low.best.similarity < 0.7);
});
test('selectCandidate trusts a DOI match regardless of title', () => {
  const current = { title: 'T', doi: '10.1145/3290605.3300233' };
  const pick = M.selectCandidate(current, [{ record: { title: 'Different', doi: 'https://doi.org/10.1145/3290605.3300233' }, source: 'crossref' }], { floor: 0.9 });
  assert.equal(pick.accepted, true);
  assert.equal(pick.best.doiMatch, true);
});
test('translator mapping keeps container and creator types', () => {
  const record = M.fromTranslator({ itemType: 'journalArticle', title: 'T', DOI: '10.1/x', publicationTitle: 'TIFS',
    date: '2019', creators: [{ firstName: 'A', lastName: 'B', creatorType: 'author' }], pages: '1-9', ISSN: '1556-6013' });
  assert.equal(record.container, 'TIFS'); assert.equal(record.issn, '1556-6013'); assert.equal(record.creators[0].creatorType, 'author');
});
test('translator mapping captures conferenceName as the venue', () => {
  const record = M.fromTranslator({ itemType: 'conferencePaper', title: "Dos and Don'ts of Machine Learning in Computer Security",
    conferenceName: '31st USENIX Security Symposium (USENIX Security 22)', date: '2022', pages: '3971-3988',
    url: 'https://www.usenix.org/conference/usenixsecurity22/presentation/arp',
    creators: [{ firstName: 'Daniel', lastName: 'Arp', creatorType: 'author' }] });
  assert.equal(record.itemType, 'conferencePaper');
  assert.equal(record.container, '31st USENIX Security Symposium (USENIX Security 22)');
  assert.equal(record.date, '2022');
});
test('isPreprint recognises arXiv records but not published ones', () => {
  assert.equal(M.isPreprint({ itemType: 'preprint', container: 'arXiv', doi: '10.48550/arXiv.2010.09470' }), true);
  assert.equal(M.isPreprint({ itemType: 'journalArticle', container: 'arXiv' }), true);
  assert.equal(M.isPreprint({ itemType: 'conferencePaper', container: 'USENIX Security Symposium', doi: '' }), false);
  // An arXiv DOI on a formally published record does not make it a preprint.
  assert.equal(M.isPreprint({ itemType: 'conferencePaper', container: 'USENIX Security Symposium', doi: '10.48550/arXiv.2010.09470' }), false);
  assert.equal(M.isPublishedType('conferencePaper'), true);
  assert.equal(M.isPublishedType('preprint'), false);
});
test('mergeSources keeps a published base free of preprint identifiers', () => {
  const published = { itemType: 'conferencePaper', title: 'Dos and Don\'ts of Machine Learning in Computer Security', creators: [],
    date: '2022', container: '31st USENIX Security Symposium (USENIX Security 22)', publisher: '', place: '',
    doi: '', pages: '3971-3988', volume: '', issue: '', issn: '', language: '', url: 'https://www.usenix.org/conference/usenixsecurity22/presentation/arp', abstractNote: '' };
  const arxiv = { itemType: 'preprint', title: 'Dos and Don\'ts of Machine Learning in Computer Security', creators: [{ lastName: 'Arp' }],
    date: '2020', container: 'arXiv', publisher: '', place: '', doi: '10.48550/arXiv.2010.09470', pages: '',
    volume: '', issue: '', issn: '', language: 'en', url: 'https://arxiv.org/abs/2010.09470', abstractNote: 'a' };
  const merged = M.mergeSources([{ record: published, source: 'url' }, { record: arxiv, source: 'openalex' }]);
  assert.equal(merged.record.container, '31st USENIX Security Symposium (USENIX Security 22)');
  assert.equal(merged.record.doi, '');
  assert.equal(merged.record.url, 'https://www.usenix.org/conference/usenixsecurity22/presentation/arp');
  assert.equal(merged.record.date, '2022');
  // The arXiv author still fills an empty field from the same paper.
  assert.equal(merged.record.creators[0].lastName, 'Arp');
});
test('merge with guardPreprint never lets arXiv downgrade a published item', () => {
  const current = { itemType: 'conferencePaper', title: 'T', creators: [], date: '2022', container: 'USENIX Security Symposium',
    publisher: '', place: '', doi: '', url: 'https://www.usenix.org/conference/usenixsecurity22/presentation/arp',
    pages: '3971-3988', volume: '', issue: '', issn: '', language: '', abstractNote: '' };
  const preprint = { itemType: 'preprint', title: 'T', creators: [{ lastName: 'Arp' }], date: '2020', container: 'arXiv',
    publisher: '', place: '', doi: '10.48550/arXiv.2010.09470', url: 'https://arxiv.org/abs/2010.09470',
    pages: '', volume: '', issue: '', issn: '', language: '', abstractNote: 'a' };
  const guarded = M.merge(current, preprint, { overwrite: true, guardPreprint: true });
  for (const key of ['itemType', 'container', 'date', 'doi', 'url']) assert.ok(!guarded.apply.includes(key), key + ' must be protected');
  assert.ok(guarded.apply.includes('creators'));
  const raw = M.merge(current, preprint, { overwrite: true });
  assert.ok(raw.apply.includes('itemType') && raw.apply.includes('container'));
});
test('field labels resolve per item type', () => {
  assert.equal(M.fieldLabel('container', 'journalArticle'), '期刊');
  assert.equal(M.fieldLabel('container', 'conferencePaper'), '会议论文集');
  assert.equal(M.fieldLabel('publisher', 'report'), '机构');
  assert.equal(M.fieldLabel('creators', 'journalArticle'), '作者');
});
test('mergeSources fills empty fields by source priority and keeps base identity', () => {
  const crossref = { itemType: 'conferencePaper', title: 'Guidelines for Human-AI Interaction', creators: [{ lastName: 'Amershi' }],
    date: '2019-05-02', container: 'CHI', publisher: '', place: '', doi: '10.1/x', pages: '1-13', volume: '', issue: '', issn: '', language: 'en', url: '', abstractNote: '' };
  const openalex = { itemType: 'conferencePaper', title: 'Guidelines for Human-AI Interaction', creators: [], date: '', container: 'CHI 2019',
    publisher: 'ACM', place: 'Glasgow', doi: '', pages: '', volume: '12', issue: '3', issn: '1556-603X', language: '', url: '', abstractNote: 'abstract' };
  const merged = M.mergeSources([{ record: crossref, source: 'crossref' }, { record: openalex, source: 'openalex' }]);
  assert.equal(merged.record.title, crossref.title);
  assert.equal(merged.record.creators[0].lastName, 'Amershi');
  assert.equal(merged.record.container, 'CHI');
  assert.equal(merged.record.publisher, 'ACM');
  assert.equal(merged.record.place, 'Glasgow');
  assert.equal(merged.record.volume, '12');
  assert.equal(merged.record.doi, '10.1/x');
  assert.deepEqual(merged.sources, ['crossref', 'openalex']);
});
test('reviewFrom marks fills and conflicts with new as the default', () => {
  const current = { itemType: 'journalArticle', title: 'T', creators: [], date: '2019', container: 'Old', publisher: '', place: '', doi: '' };
  const candidate = { itemType: 'journalArticle', title: 'T', creators: [{ lastName: 'A' }], date: '2019-05-02', container: 'New', publisher: 'ACM', place: '', doi: '' };
  const plan = M.merge(current, candidate, { overwrite: true });
  const review = M.reviewFrom(plan, current.itemType, candidate.itemType);
  const byKey = Object.fromEntries(review.map(f => [f.key, f]));
  assert.equal(byKey.creators.type, 'fill'); assert.equal(byKey.creators.choice, 'new');
  assert.equal(byKey.container.type, 'conflict'); assert.equal(byKey.container.choice, 'new');
  assert.equal(byKey.container.oldText, 'Old'); assert.equal(byKey.container.newText, 'New');
  assert.ok(!byKey.place, 'empty candidate is never proposed');
});

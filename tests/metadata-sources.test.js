// Source records and version decisions seen when completing a real library.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/metadata');
const C = require('../src/core');
const catalog = new C.Catalog(require('../data/ccf/ccf-2026.json'), require('../data/ccf/aliases.json'));
const venueOf = r => { const m = catalog.match({ itemType: r.itemType, publicationTitle: r.container, proceedingsTitle: r.container }); return m.status === 'matched' ? m.entry.id : null; };
const creators = [{ firstName: 'Jean-Baptiste', lastName: 'Alayrac' }, { firstName: 'Jeff', lastName: 'Donahue' }];
const title = 'Flamingo: a Visual Language Model for Few-Shot Learning';
const preprint = { itemType: 'preprint', title, creators, date: '2022-04-29', container: 'arXiv', doi: '10.48550/arXiv.2204.14198' };
const note = (content, extra = {}) => ({ forum: 'x', ...extra, content: Object.fromEntries(Object.entries({ title, authors: ['Jean-Baptiste Alayrac', 'Jeff Donahue'], ...content }).map(([k, v]) => [k, { value: v }])) });

test('OpenReview notes mirrored from DBLP: CoRR is arXiv, journals are journals, author objects are names', () => {
  const corr = M.fromOpenReview(note({ venue: 'CoRR 2023', venueid: 'dblp.org/journals/CORR/2023' }, { cdate: Date.UTC(2023, 0, 1) }));
  assert.deepEqual([corr.itemType, corr.container, corr.date], ['preprint', 'arXiv', '2023']);
  const journal = M.fromOpenReview(note({ venue: 'IEEE Netw. 2025', venueid: 'dblp.org/journals/network/2025', _bibtex: '@article{DBLP:journals/network/Z25,\n journal={IEEE Netw.}\n}' }));
  assert.deepEqual([journal.itemType, journal.container], ['journalArticle', 'IEEE Netw.']);
  assert.equal(M.fromOpenReview(note({ venue: 'IEEE Network', venueid: 'OpenReview.net/Public_Article', _bibtex: '@article{z,\n title={x}\n}' })).itemType, 'journalArticle');
  assert.equal(M.fromOpenReview(note({ venue: 'IEEE Network', venueid: 'OpenReview.net/Public_Article' })).itemType, '');
  assert.equal(M.fromOpenReview(note({ venue: 'ICLR 2024 poster', venueid: 'ICLR.cc/2024/Conference' })).itemType, 'conferencePaper');
  const objects = M.fromOpenReview(note({ venue: 'USENIX Security Symposium 2024', authors: [{ fullname: 'Ahmed Bouhoula', username: '' }] }));
  assert.equal(objects.creators[0].lastName, 'Bouhoula');
  assert.equal(M.isPreprint({ itemType: 'conferencePaper', container: 'CoRR 2025' }), true);
});

test('OpenReview proceedings title comes from the note BibTeX, not the presentation label', () => {
  const r = M.fromOpenReview(note({ venue: 'NeurIPS 2022 poster', venueid: 'NeurIPS.cc/2022/Conference',
    _bibtex: '@inproceedings{a,\ntitle={Flamingo},\nbooktitle={Advances in Neural Information Processing Systems},\nyear={2022}\n}' }));
  assert.equal(r.itemType, 'conferencePaper');
  assert.equal(r.container, 'Advances in Neural Information Processing Systems');
});

test('OpenAlex repository DOIs are not taken as the paper DOI', () => {
  const doi = 'https://doi.org/10.17863/cam.48429';
  const work = { display_name: 'Graph Attention Networks', doi, publication_year: 2017,
    primary_location: { source: { display_name: 'arXiv', type: 'repository' }, landing_page_url: 'http://arxiv.org/abs/1710.10903' },
    locations: [{ source: { display_name: 'Apollo', type: 'repository' }, landing_page_url: doi }] };
  assert.equal(M.fromOpenAlex(work).doi, '');
});

test('one catalog venue spelled several ways is one publication; the item type does not split it', () => {
  const crossref = { itemType: 'conferencePaper', title, creators, date: '2022', container: 'Advances in Neural Information Processing Systems 35', doi: '10.52202/068431-1723' };
  const openreview = { itemType: 'conferencePaper', title, creators, date: '2022', container: 'NeurIPS 2022' };
  const journal = { itemType: 'journalArticle', title, creators, date: '2022', container: 'Advances in Neural Information Processing Systems' };
  M.setCatalogVenue(null);
  assert.equal(M.samePublication(crossref, openreview), false);
  assert.equal(M.samePublication(journal, openreview), false);
  M.setCatalogVenue(venueOf);
  try {
    assert.equal(M.samePublication(crossref, openreview), true);
    assert.equal(M.samePublication(journal, openreview), true);
    const pick = M.selectCandidate(preprint, [{ record: crossref, source: 'crossref' }, { record: openreview, source: 'openreview' }]);
    assert.equal(pick.ambiguous, false);
    assert.equal(pick.accepted, true);
    assert.equal(M.mergeSources(pick.same).record.doi, '10.52202/068431-1723');
    // A conference paper and its later journal version stay two publications.
    const denning = { title: 'An Intrusion-Detection Model', creators: [{ lastName: 'Denning' }] };
    const two = M.selectCandidate({ ...denning, itemType: 'journalArticle' }, [
      { record: { ...denning, itemType: 'conferencePaper', container: '1986 IEEE Symposium on Security and Privacy', doi: '10.1109/SP.1986.10010' }, source: 'crossref' },
      { record: { ...denning, itemType: 'journalArticle', container: 'IEEE Transactions on Software Engineering', doi: '10.1109/TSE.1987.232894' }, source: 'crossref' }]);
    assert.equal(two.ambiguous, true);
  } finally { M.setCatalogVenue(null); }
});

test('DBLP abbreviations name the same venue', () => {
  const a = { itemType: 'journalArticle', title, creators, container: 'IEEE Network', doi: '10.1109/MNET.2025.1' };
  assert.equal(M.samePublication(a, { ...a, container: 'IEEE Netw. 2025', doi: '' }), true);
  assert.equal(M.samePublication(a, { ...a, container: 'IEEE Communications Magazine', doi: '' }), false);
});

test('author conflicts are still rejected', () => {
  const other = { itemType: 'conferencePaper', title, creators: [{ lastName: 'Smith' }, { lastName: 'Jones' }], container: 'NeurIPS 2022' };
  assert.equal(M.accept(preprint, other).ok, false);
});

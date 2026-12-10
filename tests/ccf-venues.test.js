// Venue strings as Zotero translators, Crossref, DBLP and Google Scholar write them (taken from a real library).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core');
const catalog = new C.Catalog(require('../data/ccf/ccf-2026.json'), require('../data/ccf/aliases.json'));
const conf = (proceedingsTitle, conferenceName) => ({ itemType: 'conferencePaper', proceedingsTitle, conferenceName });
const journal = (publicationTitle, journalAbbreviation) => ({ itemType: 'journalArticle', publicationTitle, journalAbbreviation });
const acronym = meta => { const r = catalog.match(meta); return r.status === 'matched' ? r.entry.acronym : r.status; };

test('conference names with edition, publisher and volume boilerplate', () => {
  const cases = {
    CVPR: ['Proceedings of the IEEE/CVF Conference on Computer Vision and Pattern Recognition', '2022 IEEE/CVF Conference on Computer Vision and Pattern Recognition (CVPR)',
      'Proceedings of the IEEE Conference on Computer Vision and Pattern Recognition', 'IEEE Computer Society Conference on Computer Vision and Pattern Recognition'],
    ICCV: ['Proceedings of the IEEE/CVF International Conference on Computer Vision', '2021 IEEE/CVF International Conference on Computer Vision (ICCV)'],
    ICLR: ['The Eleventh International Conference on Learning Representations', 'The Twenty-first International Conference on Learning Representations'],
    NeurIPS: ['NeurIPS 2023 oral', 'Advances in Neural Information Processing Systems 36'],
    CCS: ['Proceedings of the 2024 on ACM SIGSAC Conference on Computer and Communications Security',
      'Proceedings of the 2023 ACM SIGSAC Conference on Computer and Communications Security, CCS 2023, Copenhagen, Denmark, November 26-30, 2023'],
    OSDI: ['Operating Systems Design and Implementation', '18th USENIX Symposium on Operating Systems Design and Implementation (OSDI 24)'],
    ACL: ['Proceedings of the 62nd Annual Meeting of the Association for Computational Linguistics (Volume 1: Long Papers)'],
    SIGKDD: ['Proceedings of the 31st ACM SIGKDD Conference on Knowledge Discovery and Data Mining V.1'],
    SIGCOMM: ['Proceedings of the ACM SIGCOMM 2025 Conference'],
    ECCV: ['Computer Vision – ECCV 2020'],
    ESORICS: ['Computer Security – ESORICS 2025'],
    IWQoS: ['2018 IEEE/ACM 26th International Symposium on Quality of Service (IWQoS)']
  };
  for (const [want, names] of Object.entries(cases)) for (const name of names) assert.equal(acronym(conf(name)), want, name);
  assert.equal(acronym(conf('', "SIGCOMM '25: ACM SIGCOMM 2025 Conference")), 'SIGCOMM');
});

test('conference venues saved as journal articles are looked up among conferences', () => {
  assert.equal(acronym(journal('Advances in Neural Information Processing Systems', 'Adv. Neural Inf. Process. Syst.')), 'NeurIPS');
  assert.equal(acronym(journal('Advances in Neural Information Processing Systems 35')), 'NeurIPS');
  assert.equal(acronym(journal('International Conference on Learning Representations', 'Int. Conf. Learn. Represent.')), 'ICLR');
  assert.equal(acronym(journal('Proceedings of the AAAI Conference on Artificial Intelligence', 'Proc. AAAI Conf. Artif. Intell.')), 'AAAI');
  assert.equal(acronym(journal('Proceedings of the IEEE/CVF Conference on Computer Vision and Pattern Recognition')), 'CVPR');
});

test('journals keep journal identity and never fall into a similarly named conference', () => {
  assert.equal(acronym(journal('Proceedings of the IEEE')), 'Proc. IEEE');
  assert.equal(acronym(journal('IEEE/ACM Trans. Netw.')), 'TON');
  assert.equal(acronym(journal('Proceedings of the ACM on Programming Languages')), 'PACM PL');
  // Journal companions of conferences that are not in the catalog stay unmatched (fallback CCFD).
  for (const name of ['Proceedings of the ACM on Networking', 'Proceedings of the ACM on Measurement and Analysis of Computing Systems',
    'ACM SIGMETRICS Performance Evaluation Review', 'ACM Computing Surveys', 'IEEE Communications Surveys & Tutorials', 'Nature Machine Intelligence']) {
    assert.equal(catalog.match(journal(name)).status, 'unmatched', name);
  }
});

test('workshops, Findings and other side events never inherit the main conference rank', () => {
  for (const meta of [
    conf('2025 IEEE/CVF International Conference on Computer Vision Workshops (ICCVW)'),
    conf('IEEE INFOCOM 2020 - IEEE Conference on Computer Communications Workshops (INFOCOM WKSHPS)'),
    conf('INFOCOM WKSHPS'),
    conf('', 'NeurIPS 2024 Workshop on Open-World Agents'),
    conf('Findings of the Association for Computational Linguistics: EMNLP 2023'),
    journal('NeurIPS 2023 Workshop on Instruction Tuning')
  ]) assert.equal(catalog.match(meta).status, 'unmatched', JSON.stringify(meta));
  // OpenReview's "<venue> <year> Poster/Oral/Spotlight" is the main track's presentation format.
  assert.equal(acronym(conf('ICML 2023 Poster')), 'ICML');
  assert.equal(acronym(conf('ICLR 2024 spotlight')), 'ICLR');
  assert.equal(catalog.match(conf('SIGCOMM 2023 Posters and Demos')).status, 'unmatched');
  // A venue that is itself a workshop in the catalog still matches that entry.
  assert.equal(acronym(conf('Proceedings of the 2006 workshop on New security paradigms')), 'NSPW');
});

test('an acronym only counts when the rest of the venue agrees with it', () => {
  for (const name of ['2021 2nd Information Communication Technologies Conference (ICTC)', 'Some Unknown Conference (CCS)', 'Robotics: Science and Systems X']) {
    assert.equal(catalog.match(conf(name)).status, 'unmatched', name);
  }
});

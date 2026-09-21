const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core');
const data = require('../data/ccf/ccf-2026.json');
const aliases = require('../data/ccf/aliases.json');
const presets = require('../config/tag-presets.json');
const catalog = new C.Catalog(data, aliases);
const conf = name => ({ itemType: 'conferencePaper', proceedingsTitle: name });
const journal = name => ({ itemType: 'journalArticle', publicationTitle: name });
const tag = name => ({ tag: name, type: 0 });

test('catalog has 681 valid unique entries with source hash and pages', () => {
  assert.equal(data.entries.length, 681); assert.equal(new Set(data.entries.map(e => e.id)).size, 681);
  assert.match(data.sourceSHA256, /^[a-f0-9]{64}$/);
  assert.ok(data.entries.every(e => /^[ABC]$/.test(e.rank) && e.page >= 2 && e.page <= 72));
  assert.ok(!data.entries.some(e => e.acronym === 'ICVRV'));
});
test('PDF known security venues', () => {
  for (const name of ['TIFS','TDSC']) assert.equal(catalog.match(journal(name)).entry.rank,'A');
  for (const name of ['CCS','NDSS','USENIX Security','S&P']) assert.equal(catalog.match(conf(name)).entry.rank,'A');
});
test('every full venue name matches within its type or explicitly reports ambiguity', () => {
  for (const e of data.entries) {
    const r=catalog.match(e.kind==='journal'?journal(e.name):conf(e.name));
    assert.ok(['matched','ambiguous'].includes(r.status),e.name+': '+r.reason);
    if(r.status==='matched')assert.equal(r.entry.rank,e.rank,e.name);
  }
});
test('conference year and edition decoration', () => {
  assert.equal(catalog.match(conf('Proceedings of the 2025 32nd ACM SIGSAC Conference on Computer and Communications Security')).entry.acronym,'CCS');
  assert.equal(catalog.match(conf('2024 IEEE Symposium on Security and Privacy (SP)')).entry.rank,'A');
});
test('full title plus correct trailing acronym', () => {
  assert.equal(catalog.match(conf('IEEE International Conference on Computer Communications (INFOCOM)')).entry.rank,'A');
});
test('no inference from unknown title plus a familiar acronym', () => {
  assert.equal(catalog.match(conf('Some Unknown Event (CCS)')).status,'unmatched');
});
test('workshops and companion events do not inherit main conference rank', () => {
  for(const name of ['IEEE Symposium on Security and Privacy Workshops','WWW Companion','CCS Workshop','ACM Conference on Computer and Communications Security Posters']) {
    assert.equal(catalog.match(conf(name)).status,'unmatched');
  }
  assert.equal(catalog.match({...conf('CCS'),conferenceName:'CCS Workshop'}).status,'unmatched');
});
test('WWW acronym distinguishes journal and conference', () => {
  assert.equal(catalog.match(journal('WWW')).entry.rank,'B');
  assert.equal(catalog.match(conf('WWW')).entry.rank,'A');
});
test('conflicting venue fields are ambiguous', () => {
  assert.equal(catalog.match({...conf('CCS'),conferenceName:'NDSS'}).status,'ambiguous');
});
test('preprints, missing and unknown venues get no grade', () => {
  assert.equal(catalog.match({itemType:'preprint',publicationTitle:'CCS'}).status,'unmatched');
  assert.equal(catalog.match(journal('arXiv')).status,'unmatched');
  assert.equal(catalog.match(conf('')).status,'unmatched');
  assert.equal(catalog.match(journal('not in this catalog')).status,'unmatched');
});
test('legacy venue rename available', () => assert.equal(catalog.match(conf('USENIX ATC')).entry.rank,'A'));
test('read status replacement preserves all other metadata tags', () => {
  const result=C.tagEdit([tag('状态/待读'),tag('方法/LLM'),{tag:'imported',type:1}],presets.groups[0],'状态/已精读','add');
  assert.deepEqual(result,C.tagsSorted([tag('状态/已精读'),tag('方法/LLM'),{tag:'imported',type:1}]));
});
test('multi labels are independent and repeated adds idempotent', () => {
  const g=presets.groups[1]; const first=C.tagEdit([tag('方法/LLM')],g,'方法/图学习','add');
  assert.equal(first.length,2);assert.deepEqual(C.tagEdit(first,g,'方法/图学习','add'),first);
  assert.deepEqual(C.tagEdit(first,g,'方法/图学习','remove'),[tag('方法/LLM')]);
});
test('undo preserves unrelated edits', () => {
  const r=C.undoPatch([tag('方法/LLM'),tag('personal')],[],[tag('方法/LLM')]);
  assert.equal(r.ok,true);assert.deepEqual(r.tags,[tag('personal')]);
});
test('undo rejects changes to affected tags and exclusive state', () => {
  assert.equal(C.undoPatch([],[],[tag('方法/LLM')]).ok,false);
  assert.equal(C.undoPatch([tag('状态/已精读')],[tag('状态/待读')],[tag('状态/在读')]).ok,false);
});
test('validate presets prohibits duplicates and wrong exclusive groups', () => {
  assert.equal(C.validatePresets(presets),presets);
  const bad=structuredClone(presets);bad.groups[1].options.push(bad.groups[1].options[0]);
  assert.throws(()=>C.validatePresets(bad));
});
test('automatic CCF preserves manual and legacy tags', () => {
  const match=catalog.match(conf('CCS'));
  assert.equal(C.ccfPlan([tag('#CCFB')],match,null,'a').status,'manual');
  assert.equal(C.ccfPlan([tag('CCF/B')],match,null,'a').status,'manual');
});
test('automatic CCF can replace only its own tag', () => {
  const result=C.ccfPlan([tag('CCF/B'),tag('personal')],catalog.match(conf('CCS')),{ownedTag:'CCF/B'},'x');
  assert.equal(result.status,'apply');assert.deepEqual(result.tags,C.tagsSorted([tag('CCF/A'),tag('personal')]));
});
test('locked results and stale venue changes protected', () => {
  assert.equal(C.ccfPlan([],catalog.match(conf('CCS')),{locked:true},'x').status,'locked');
  assert.equal(C.ccfPlan([tag('CCF/A')],catalog.match(conf('Unknown')),{ownedTag:'CCF/A',fingerprint:'old'},'new').status,'stale');
});
test('repeated unmatched checks retain the stale-grade warning', () => {
  const record={ownedTag:'CCF/A',fingerprint:'new',status:'stale'};
  assert.equal(C.ccfPlan([tag('CCF/A')],catalog.match(journal('Unknown')),record,'new').status,'stale');
});

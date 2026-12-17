const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core');
const data = require('../data/ccf/ccf-2026.json');
const aliases = require('../data/ccf/aliases.json');
const presets = require('../config/tag-presets.json');
const catalog = new C.Catalog(data, aliases);
const grp = id => presets.groups.find(g => g.id === id);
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
test('a trailing edition year in the venue or acronym still matches', () => {
  assert.equal(catalog.match(conf('31st USENIX Security Symposium (USENIX Security 22)')).entry.acronym,'USENIX Security');
  assert.equal(catalog.match(conf('USENIX Security 22')).entry.acronym,'USENIX Security');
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
  const result=C.tagEdit([tag('状态/待读'),tag('方法/LLM'),{tag:'imported',type:1}],grp('status'),'状态/精读','add');
  assert.deepEqual(result,C.tagsSorted([tag('状态/精读'),tag('方法/LLM'),{tag:'imported',type:1}]));
});
test('multi labels are independent and repeated adds idempotent', () => {
  const g=grp('method'); const first=C.tagEdit([tag('方法/LLM')],g,'方法/图学习','add');
  assert.equal(first.length,2);assert.deepEqual(C.tagEdit(first,g,'方法/图学习','add'),first);
  assert.deepEqual(C.tagEdit(first,g,'方法/图学习','remove'),[tag('方法/LLM')]);
});
test('undo preserves unrelated edits', () => {
  const r=C.undoPatch([tag('方法/LLM'),tag('personal')],[],[tag('方法/LLM')]);
  assert.equal(r.ok,true);assert.deepEqual(r.tags,[tag('personal')]);
});
test('undo rejects changes to affected tags and exclusive state', () => {
  assert.equal(C.undoPatch([],[],[tag('方法/LLM')]).ok,false);
  assert.equal(C.undoPatch([tag('状态/精读')],[tag('状态/待读')],[tag('状态/在读')]).ok,false);
});
test('validate presets prohibits duplicates and wrong exclusive groups', () => {
  assert.equal(C.validatePresets(presets),presets);
  const bad=structuredClone(presets);bad.groups[1].options.push(bad.groups[1].options[0]);
  assert.throws(()=>C.validatePresets(bad));
});
test('validate presets rejects bad structure', () => {
  const mut = fn => { const v = structuredClone(presets); fn(v); return v; };
  const g = id => v => v.groups.find(x => x.id === id);
  assert.throws(() => C.validatePresets({ ...presets, schemaVersion: 1 }));
  assert.throws(() => C.validatePresets(mut(v => { g('task')(v).options[0].domains = ['nope']; })));
  assert.throws(() => C.validatePresets(mut(v => { v.domains[1].collection = v.domains[0].collection; })));
  assert.throws(() => C.validatePresets(mut(v => { g('mark')(v).prefix = '核心/'; })), 'tags must start with the prefix');
  assert.throws(() => C.validatePresets(mut(v => { g('mark')(v).prefix = g('status')(v).prefix; })), 'prefixes are unique');
  assert.throws(() => C.validatePresets(mut(v => { g('mark')(v).id = 'status'; })), 'ids are unique');
  assert.throws(() => C.validatePresets(mut(v => { g('task')(v).selection = 'both'; })));
  assert.throws(() => C.validatePresets(mut(v => { g('task')(v).prefix = '等级/'; g('task')(v).options = []; })), 'CCF prefix is reserved');
  assert.throws(() => C.validatePresets(mut(v => { g('mark')(v).options[0].tag = '#核心'; })));
  assert.throws(() => C.validatePresets(mut(v => { g('mark')(v).options[0].color = 'red'; })));
  assert.throws(() => C.validatePresets(mut(v => { g('mark')(v).options[0].color = '#FFF'; })));
  // Tags are unique across groups, not only inside one.
  assert.throws(() => C.validatePresets(mut(v => { g('type')(v).options.push({ label: 'x', tag: '类型/综述' }); })));
});
test('validate presets allows a free number of groups, empty groups and optional fields', () => {
  const v = structuredClone(presets);
  v.groups = v.groups.filter(x => x.id !== 'input' && x.id !== 'issue');
  v.groups.push({ id: 'g1', label: '新', selection: 'single', prefix: '新/', options: [] });
  v.groups.push({ id: 'g2', label: '另', selection: 'multiple', prefix: '另/', options: [{ label: 'a', tag: '另/a' }] });
  assert.equal(C.validatePresets(v), v);
  // A 0.4.0 stored vocabulary (no colors, multiple 标记 group) still validates.
  const old = structuredClone(presets); const mark = old.groups.find(x => x.id === 'mark');
  mark.selection = 'multiple'; mark.options = [{ label: '核心', tag: '核心' }]; for (const gr of old.groups) for (const o of gr.options) delete o.color;
  assert.equal(C.validatePresets(old), old);
});
test('at most nine colored options', () => {
  const v = structuredClone(presets), extra = [...Array(10).keys()].map(i => ({ label: 'c' + i, tag: '任务/c' + i, color: '#112233' }));
  v.groups.find(x => x.id === 'task').options = extra.slice(0, 7);
  assert.throws(() => C.validatePresets(v), /彩色/);          // 7 + 在读/精读/核心/水 = 11
  v.groups.find(x => x.id === 'task').options = extra.slice(0, 5);
  assert.equal(C.validatePresets(v), v);                       // exactly 9
});
test('default presets: seven top-level collections, quality mark under status', () => {
  assert.deepEqual([presets.inbox, ...presets.domains.map(d => d.collection)], ['00 收件箱', '10 网络流量安全', '20 系统与其他安全', '30 机器学习', '40 LLM', '50 视觉与多模态', '90 学位论文与其他']);
  assert.deepEqual(presets.groups.map(g => g.label), ['状态', '标记', '任务', '输入', '方法', '议题', '类型']);
  assert.deepEqual(grp('status').options.map(o => o.label), ['在读', '略读', '精读']);
  assert.deepEqual(grp('mark').options.map(o => o.label), ['核心', '水']);
  assert.equal(grp('mark').selection, 'single');
  assert.deepEqual(C.coloredTags(presets, '#').map(c => c.name), ['#状态/在读', '#状态/精读', '#核心', '#水']);
});
test('mark is single choice: 核心 and 水 replace each other without touching other tags', () => {
  const m = grp('mark');
  assert.deepEqual(C.tagEdit([], m, '核心', 'add', '#'), [tag('#核心')]);
  assert.deepEqual(C.tagEdit([tag('#核心'), tag('#方法/LLM'), tag('plain')], m, '水', 'add', '#'), C.tagsSorted([tag('#水'), tag('#方法/LLM'), tag('plain')]));
  assert.deepEqual(C.tagEdit([tag('核心')], m, '水', 'add', '#'), [tag('#水')]);
  assert.deepEqual(C.tagEdit([tag('#水')], m, '水', 'remove', '#'), []);
  assert.deepEqual(C.tagEdit([tag('#状态/在读')], m, '核心', 'add', ''), C.tagsSorted([tag('#状态/在读'), tag('核心')]));
  assert.equal(C.undoPatch([tag('#水')], [tag('#核心')], [tag('#水')]).ok, true);
});
const names = (id, placements, present) => C.visibleOptions(grp(id), placements, present).map(o => o.label);
const at = (...domains) => ({ inbox: false, domains });
test('every option of task/input/method/issue states its domains; status, mark and type are universal', () => {
  for (const id of ['task', 'input', 'method', 'issue']) assert.ok(grp(id).options.every(o => o.domains?.length), id);
  for (const id of ['status', 'mark', 'type']) assert.ok(grp(id).options.every(o => !o.domains), id);
});
test('domain filtering of options, including hiding a whole group', () => {
  const net = at('network'), sys = at('system'), ml = at('ml'), llm = at('llm'), vis = at('vision'), other = at('other');
  assert.ok(names('task', [net]).includes('入侵检测') && !names('task', [net]).includes('溯源'));
  assert.ok(names('task', [sys]).includes('溯源') && !names('task', [sys]).includes('流量生成'));
  assert.ok(names('task', [net, sys]).includes('溯源') && names('task', [net, sys]).includes('流量生成'));
  // Different domains see different method options.
  assert.ok(names('method', [llm]).includes('推理与思维链') && !names('method', [net]).includes('推理与思维链'));
  assert.ok(names('method', [vis]).includes('视觉语言模型') && !names('method', [ml]).includes('视觉语言模型'));
  assert.ok(names('method', [net]).includes('LLM') && !names('method', [llm]).includes('LLM'));
  // A group with nothing for the domain is hidden entirely (empty list).
  assert.deepEqual(names('task', [ml]), []);
  assert.deepEqual(names('input', [llm]), []);
  assert.deepEqual(names('input', [sys]), []);
  assert.deepEqual(names('issue', [other]), []);
  assert.deepEqual(names('input', [net]).length, 4);
  // Unrestricted groups show everywhere.
  for (const p of [ml, llm, vis, other]) { assert.equal(names('status', [p]).length, 3); assert.equal(names('mark', [p]).length, 2); assert.equal(names('type', [p]).length, 6); }
  // Inbox (or an unfiled paper, even mixed into a selection) shows everything.
  for (const id of ['task', 'input', 'method', 'issue']) {
    assert.equal(names(id, [{ inbox: true, domains: [] }]).length, grp(id).options.length);
    assert.equal(names(id, [net, { inbox: false, domains: [] }]).length, grp(id).options.length);
  }
  // Tags a paper already has stay visible.
  assert.deepEqual(names('task', [ml], new Set(['任务/溯源'])), ['溯源']);
});
test('every option listed under a domain was either used there or has an explicit assignment', () => {
  // Spot checks of values used in the library: 方法/视觉语言模型 only in 50, 理论 universal, 双曲空间 in 30 and 50.
  const where = (id, label) => grp(id).options.find(o => o.label === label).domains;
  assert.deepEqual(where('method', '视觉语言模型'), ['vision']);
  assert.deepEqual(where('method', '双曲空间'), ['ml', 'vision']);
  assert.ok(where('issue', '跨域泛化').includes('vision') && where('issue', '跨域泛化').includes('ml'));
  assert.ok(where('task', '网站指纹').includes('system'));
  for (const d of ['ml', 'llm', 'vision']) assert.ok(presets.groups.find(x => x.id === 'method').options.filter(o => o.domains.includes(d)).length >= 5, d);
});
test('color plan: sets wanted tags at vocabulary positions, leaves other colored tags, writes nothing when consistent', () => {
  const wanted = C.coloredTags(presets, '#');
  const have = [{ name: '#状态/在读', color: '#FF8C19' }, { name: '#状态/精读', color: '#2EA8E5' }, { name: '#核心', color: '#E04646' }];
  assert.deepEqual(C.colorPlan(wanted, have), [{ name: '#水', color: '#999999', position: 3 }]);
  assert.deepEqual(C.colorPlan(wanted, [...have, { name: '#水', color: '#999999' }]), []);
  assert.deepEqual(C.colorPlan(wanted, [...have, { name: '#水', color: '#999999'.toLowerCase() }]), []);
  assert.deepEqual(C.colorPlan(wanted, []).map(o => [o.name, o.position]), [['#状态/在读', 0], ['#状态/精读', 1], ['#核心', 2], ['#水', 3]]);
  // A user's own colored tag in front pushes ours back: positions are the vocabulary index, applied in sequence.
  const mine = { name: '#mine', color: '#112233' };
  const ops = C.colorPlan(wanted, [mine, ...have]);
  assert.deepEqual(ops.map(o => [o.name, o.position]), [['#状态/在读', 0], ['#状态/精读', 1], ['#核心', 2], ['#水', 3]]);
  assert.ok(!ops.some(o => o.name === '#mine'));
  // A changed color is rewritten in place; a dropped color is cleared only if the tag is no longer wanted.
  assert.deepEqual(C.colorPlan(wanted, [{ ...have[0], color: '#000000' }, ...have.slice(1)]).map(o => o.name), ['#状态/在读', '#水']);
  assert.deepEqual(C.colorPlan([], [mine, ...have], ['#核心']), [{ name: '#核心', color: false }]);
  assert.deepEqual(C.colorPlan(wanted, [...have], ['#核心']).map(o => o.color === false), [false]);
});
test('rename plan: only real renames, counts attached, chains and swaps rejected', () => {
  const count = { '方法/LLM': 11, '任务/溯源': 4 };
  assert.deepEqual(C.renamePlan([{ from: '方法/LLM', to: '方法/大模型' }, { from: '任务/溯源', to: '任务/溯源' }, { from: '', to: 'x' }], f => count[f]),
    [{ from: '方法/LLM', to: '方法/大模型', count: 11 }]);
  assert.deepEqual(C.renamePlan([]), []);
  assert.throws(() => C.renamePlan([{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }]));
  assert.throws(() => C.renamePlan([{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }]));
  assert.throws(() => C.renamePlan([{ from: 'a', to: 'c' }, { from: 'b', to: 'c' }]));
});
test('collection plan moves between inbox and domains', () => {
  assert.deepEqual(C.collectionPlan(['00 收件箱', 'mine'], 'network', presets), { add: ['10 网络流量安全'], remove: ['00 收件箱'] });
  assert.deepEqual(C.collectionPlan(['10 网络流量安全', '30 机器学习'], 'ml', presets), { add: [], remove: ['10 网络流量安全'] });
  assert.deepEqual(C.collectionPlan(['30 机器学习'], 'inbox', presets), { add: ['00 收件箱'], remove: ['30 机器学习'] });
  assert.deepEqual(C.collectionPlan(['mine'], 'inbox', presets), { add: ['00 收件箱'], remove: [] });
  assert.throws(() => C.collectionPlan([], 'zzz', presets));
});
test('collection undo detects later changes', () => {
  assert.deepEqual(C.collectionUndo([2, 9], [1, 9], [2, 9]), { ok: true, collections: [9, 1] });
  assert.equal(C.collectionUndo([9], [1, 9], [2, 9]).ok, false);
  assert.equal(C.collectionUndo([1, 2], [1], [2]).ok, false);
});
test('health check groups', () => {
  const rec = (id, collections, tags = []) => ({ id, collections, tags });
  const r = C.healthCheck([
    rec(1, []), rec(2, ['10 网络流量安全', '30 机器学习'], ['#状态/精读']), rec(3, ['00 收件箱', '40 LLM'], ['#状态/精读']),
    rec(4, ['00 收件箱'], ['#任务/不存在', '#等级/CCFA']), rec(5, ['30 机器学习'], ['#等级/CCFZ', 'free text', '#状态/精读']), rec(6, ['00 收件箱'])
  ], presets);
  assert.deepEqual(r, { noPlace: [1], multiDomain: [2], inboxAndDomain: [3], unknownTag: [4, 5] });
});
test('CCF tags accept new, old and legacy formats as one logical tag', () => {
  assert.equal(C.ccfLevel('等级/CCFA'),'A');
  assert.equal(C.ccfLevel('#等级/CCFC'),'C');
  assert.equal(C.ccfLevel('等级/未知'),'未知');
  assert.equal(C.ccfTag('CCF/A'),false);
  assert.equal(C.isCCF('CCF/A'),true);
  assert.equal(C.isCCF('#CCFB'),true);
  assert.equal(C.isCCF('方法/LLM'),false);
  assert.equal(C.normalizeCCF('CCF/B'),'等级/CCFB');
  assert.equal(C.normalizeCCF('#CCFB'),'等级/CCFB');
  assert.equal(C.normalizeCCF('等级/未知'),'等级/未知');
  assert.equal(C.normalizeCCF('random'),null);
});
test('automatic CCF writes the new format and protects manual tags', () => {
  const match=catalog.match(conf('CCS'));
  assert.deepEqual(C.ccfPlan([],match,null,'a').tags,[tag('等级/CCFA')]);
  assert.equal(C.ccfPlan([tag('#CCFB')],match,null,'a').status,'manual');
  assert.equal(C.ccfPlan([tag('CCF/B')],match,null,'a').status,'manual');
  assert.equal(C.ccfPlan([tag('等级/CCFB')],match,null,'a').status,'manual');
});
test('automatic CCF replaces only its own tag and migrates old formats', () => {
  const match=catalog.match(conf('CCS'));
  const result=C.ccfPlan([tag('CCF/B'),tag('personal')],match,{ownedTag:'等级/CCFB'},'x');
  assert.equal(result.status,'apply');assert.deepEqual(result.tags,C.tagsSorted([tag('等级/CCFA'),tag('personal')]));
  assert.equal(result.ownedTag,'等级/CCFA');
});
test('unmatched journals, conferences and preprints fall back to unknown', () => {
  const unmatched=catalog.match(conf('Unknown venue'));
  const plan=C.ccfPlan([],unmatched,null,'x',{allowFallback:true});
  assert.equal(plan.status,'apply');assert.deepEqual(plan.tags,[tag('等级/未知')]);
  assert.equal(C.ccfPlan([],unmatched,null,'x',{allowFallback:false}).status,'unmatched');
  const preprint=catalog.match({itemType:'preprint',publicationTitle:'arXiv'});
  assert.deepEqual(C.ccfPlan([],preprint,null,'x',{allowFallback:true}).tags,[tag('等级/未知')]);
});
test('a published but uncatalogued venue falls back to CCFD, not unknown', () => {
  const unmatched=catalog.match(conf('Unknown venue'));
  const plan=C.ccfPlan([],unmatched,null,'x',{allowFallback:true,fallback:'等级/CCFD'});
  assert.equal(plan.status,'apply');assert.deepEqual(plan.tags,[tag('等级/CCFD')]);
  const owned={ownedTag:'等级/未知',fingerprint:'a',status:'unmatched'};
  const upgrade=C.ccfPlan([tag('等级/未知')],unmatched,owned,'b',{allowFallback:true,fallback:'等级/CCFD'});
  assert.equal(upgrade.status,'apply');assert.deepEqual(upgrade.tags,[tag('等级/CCFD')]);
});
test('unknown fallback upgrades to a rank and honors the # prefix', () => {
  const owned={ownedTag:'等级/未知',fingerprint:'a',status:'unmatched'};
  const plan=C.ccfPlan([tag('等级/未知')],catalog.match(conf('CCS')),owned,'a',{prefix:'#'});
  assert.equal(plan.status,'apply');assert.deepEqual(plan.tags,[tag('#等级/CCFA')]);
  const again=C.ccfPlan(plan.tags,catalog.match(conf('Unknown')),{ownedTag:'等级/CCFA',fingerprint:'a',status:'matched'},'b',{prefix:'#'});
  assert.equal(again.status,'stale');
});
test('locked results and stale venue changes protected', () => {
  assert.equal(C.ccfPlan([],catalog.match(conf('CCS')),{locked:true},'x').status,'locked');
  assert.equal(C.ccfPlan([tag('等级/CCFA')],catalog.match(conf('Unknown')),{ownedTag:'等级/CCFA',fingerprint:'old'},'new').status,'stale');
});
test('repeated unmatched checks retain the stale-grade warning', () => {
  const record={ownedTag:'等级/CCFA',fingerprint:'new',status:'stale'};
  assert.equal(C.ccfPlan([tag('等级/CCFA')],catalog.match(journal('Unknown')),record,'new').status,'stale');
});
test('manual CCF level replaces every old format', () => {
  assert.deepEqual(C.ccfManual([tag('状态/待读'),tag('CCF/A'),tag('#等级/CCFB')],'D'),
    C.tagsSorted([tag('状态/待读'),tag('等级/CCFD')]));
  assert.deepEqual(C.ccfManual([],'未知','#'),[tag('#等级/未知')]);
  assert.throws(()=>C.ccfManual([],'X'));
});
test('# prefix is applied on write and migrates the other form', () => {
  const g=grp('method');
  assert.deepEqual(C.tagEdit([tag('方法/LLM')],g,'方法/LLM','add','#'),[tag('#方法/LLM')]);
  assert.deepEqual(C.tagEdit([tag('#方法/LLM')],g,'方法/LLM','remove','#'),[]);
  assert.deepEqual(C.tagEdit([tag('#方法/LLM')],g,'方法/图学习','add','#'),C.tagsSorted([tag('#方法/LLM'),tag('#方法/图学习')]));
  assert.deepEqual(C.tagEdit([tag('#状态/待读')],grp('status'),'状态/精读','add','#'),[tag('#状态/精读')]);
});
test('undo treats decorations as the same logical tag', () => {
  const r=C.undoPatch([tag('#方法/LLM')],[],[tag('方法/LLM')]);
  assert.equal(r.ok,true);assert.deepEqual(r.tags,[]);
  assert.equal(C.undoPatch([tag('#状态/精读')],[tag('状态/待读')],[tag('#状态/在读')]).ok,false);
});

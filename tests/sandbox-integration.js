// Headless Zotero sandbox integration test for 0.7.0 (run via sandbox/run.sh, body of an async function).
//   RT_XPI=<path to xpi> ./run.sh <this file> out.json     (RT_XPI defaults to dist/zotero-research-tags-0.7.0.xpi in this repo)
// The library must be a throwaway copy that already has the 00/10/.../90 top-level collections; run reset-data.sh afterwards.
const R = {}, step = (name, ok, detail) => { R[name] = { ok: !!ok, ...(detail === undefined ? {} : { detail }) }; };
const wait = ms => Zotero.Promise.delay(ms);
const lib = Zotero.Libraries.userLibraryID;
const countRank = () => Zotero.DB.valueQueryAsync("SELECT COUNT(*) FROM itemTags JOIN tags USING(tagID) WHERE name LIKE ? OR name LIKE ?", ['#等级/%', '等级/%']);
const rankBefore = await countRank();

// a. install
const xpi = Services.env.get('RT_XPI') || PathUtils.join(PathUtils.parent(PathUtils.parent(Services.env.get('SANDBOX_SCRIPT'))), 'dist', 'zotero-research-tags-0.7.0.xpi');
const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
const addon = await AddonManager.installTemporaryAddon(Zotero.File.pathToFile(xpi));
for (let i = 0; i < 50 && !Zotero.ResearchTags?.alive; i++) await wait(200);
const app = Zotero.ResearchTags;
step('a.install', addon?.id && app?.alive, { id: addon?.id, version: addon?.version });
const w = Zotero.getMainWindow();
step('a.mainWindow', !!w, !!w);
const doc = w?.document;
step('a.toolbarButtons', doc?.getElementById('research-tags-button')?.getAttribute('label') === '归档' && !!doc.getElementById('research-tags-metadata-button'));
step('a.contextMenu', !!doc?.querySelector('#zotero-itemmenu menuitem[label="归档与标签…"]'));
step('a.panel', !!doc?.getElementById('research-tags-panel'));
step('a.apiKeyPrefs', ['semanticScholarKey', 'openAlexKey'].every(k => Zotero.Prefs.get(app.pref + 'metadata.' + k, true) === ''));
app.setSetting('presets', ''); app.setSetting('metadata.auto', false); app.setSetting('etherealPrefix', true);
const rankAfterInstall = await countRank();
step('f.noScanOnInstall', rankBefore === rankAfterInstall, { before: rankBefore, after: rankAfterInstall });

// b. API facts
const cols = Zotero.Collections.getByLibrary(lib);
const top = cols.filter(c => !c.parentID);
step('b.topLevelCollections', top.length === 7 && cols.every(c => c.libraryID === lib), top.map(c => c.name));
const all = await Zotero.Items.getAll(lib, true);
step('b.getAll', all.length > 0 && all.every(i => i.libraryID === lib), all.length);
const regular = all.filter(i => i.isRegularItem() && !i.deleted);
await Zotero.Items.loadDataTypes(regular, ['itemData', 'tags', 'collections']);
step('b.loadDataTypes', regular.every(i => i._loaded.itemData && i._loaded.tags && i._loaded.collections));
const sel = await w.ZoteroPane.selectItems?.([regular[0].id]);
step('b.selectItems', typeof w.ZoteroPane.selectItems === 'function', { returned: String(sel) });
const t = new Zotero.Collection({ libraryID: lib, name: '__rt_probe' }); await t.saveTx();
step('b.newTopCollection', Zotero.Collections.getByLibrary(lib).some(c => c.id === t.id && !c.parentID));
await t.eraseTx();

// c. archive flow
const inbox = top.find(c => c.name === '00 收件箱'), ml = top.find(c => c.name === '30 机器学习'), net = top.find(c => c.name === '10 网络流量安全');
const pool = regular.filter(i => i.getCollections().length === 1 && i.getCollections()[0] === inbox.id);
const [p1, p2] = pool;
const snap = i => ({ cols: i.getCollections().sort(), tags: i.getTags().map(x => x.tag).sort() });
const before1 = snap(p1), before2 = snap(p2);
await app.run(() => app.editDomain([p1.id], 'ml'));
step('c.domainWrite', JSON.stringify(p1.getCollections()) === JSON.stringify([ml.id]), snap(p1).cols);
const gc = p1.getCollections(); step('b.getCollectionsIds', gc.every(n => Number.isInteger(n)));
const g = app.groups();
await app.run(() => app.editTags([p1.id], g.find(x => x.id === 'method'), '方法/对比学习', 'add'));
await app.run(() => app.editTags([p1.id], g.find(x => x.id === 'status'), '状态/精读', 'add'));
const tg = p1.getTags().map(x => x.tag);
step('c.tags', tg.includes('#方法/对比学习') && tg.includes('#状态/精读') && JSON.stringify(p1.getCollections()) === JSON.stringify([ml.id]), tg);
for (let k = 0; k < 3; k++) await app.run(() => app.undo());
const after1 = snap(p1);
step('c.undoRestores', JSON.stringify(after1) === JSON.stringify(before1), { before1, after1 });
// mixed state: p1 -> ml, p2 -> net
await app.run(() => app.editDomain([p1.id], 'ml')); await app.run(() => app.editDomain([p2.id], 'network'));
const pl = [p1, p2].map(i => app.placementOf(i));
const opts = app.core.visibleOptions(g.find(x => x.id === 'task'), pl, new Set());
step('c.mixedPlacement', pl[0].domains[0] === 'ml' && pl[1].domains[0] === 'network' && opts.some(o => o.tag === '任务/入侵检测'), { pl, n: opts.length });
await app.run(() => app.undo()); await app.run(() => app.undo());
step('c.batchUndo', JSON.stringify(snap(p1)) === JSON.stringify(before1) && JSON.stringify(snap(p2)) === JSON.stringify(before2));

// d. new item without collection -> inbox
const ni = new Zotero.Item('journalArticle'); ni.setField('title', '__rt new paper'); await ni.saveTx();
await wait(4500); await app.tail; await ni.reload();
step('d.newToInbox', JSON.stringify(ni.getCollections()) === JSON.stringify([inbox.id]), ni.getCollections());
const ni2 = new Zotero.Item('journalArticle'); ni2.setField('title', '__rt filed paper'); ni2.setCollections([net.id]); await ni2.saveTx();
await wait(4500); await app.tail; await ni2.reload();
step('d.filedStays', JSON.stringify(ni2.getCollections()) === JSON.stringify([net.id]), ni2.getCollections());

// panel render (popup itself not shown headless)
const st = app.windows.get(w); st.ids = [p1.id];
await app.render(w);
const host = st.panel.querySelector('.rt-host');
step('a.panelRender', host && host.querySelectorAll('button').length > 10, host?.querySelectorAll('button').length);
st.health = await app.healthScan(); await app.render(w);
step('e.panelHealthLabels', [...host.querySelectorAll('button')].filter(b => /：\d+$/.test(b.textContent)).length === 4);

// e. health
const h0 = await app.healthScan();
const cnt = h => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, Array.isArray(v) ? v.length : v]));
await app.run(() => app.editDomain([p1.id], 'ml'));
p1.setCollections([...p1.getCollections(), net.id]); await p1.saveTx();
const h1 = await app.healthScan();
step('e.health', h1.multiDomain.length === h0.multiDomain.length + 1 && !('noStatus' in h1), { migrated: cnt(h0), withExtraDomain: cnt(h1) });
p1.setCollections(before1.cols); await p1.saveTx();
step('e.noPlaceItems', true, (await Promise.all(h0.noPlace.map(id => Zotero.Items.getAsync(id)))).map(i => i.getField('title')));

// ---- 0.5.0: tag colors, domain-specific options, quality mark, vocabulary editing ----
const xhtml = 'http://www.w3.org/1999/xhtml';
const colorList = () => (Zotero.SyncedSettings.get(lib, 'tagColors') || []).map(c => c.name);
for (let i = 0; i < 40 && !colorList().includes('#水'); i++) await wait(250);
const colorsOf = () => Zotero.SyncedSettings.get(lib, 'tagColors') || [];
step('g.colorsSetOnStartup', JSON.stringify(colorList()) === JSON.stringify(['#状态/在读', '#状态/精读', '#核心', '#水']) && colorsOf()[3].color.toUpperCase() === '#999999', colorsOf());
Zotero.Tags.setColor(lib, '#__mine', '#123456');            // a user's own colored tag
await wait(300);
const nOps = await app.vocab.syncColors();
step('g.colorsIdempotentAndOthersKept', nOps === 0 && colorList().join() === ['#状态/在读', '#状态/精读', '#核心', '#水', '#__mine'].join(), { nOps, now: colorList() });

// panel contents per domain
await Zotero.Items.loadDataTypes(regular, ['itemData', 'tags', 'collections']);
const inCol = name => regular.find(i => i.getCollections().length === 1 && i.getCollections()[0] === top.find(c => c.name === name)?.id);
const papers = { network: inCol('10 网络流量安全'), ml: inCol('30 机器学习'), llm: inCol('40 LLM'), vision: inCol('50 视觉与多模态'), inbox: inCol('00 收件箱') };
async function panel(item) {
  st.ids = [item.id]; await app.render(w);
  const sections = {}, order = [];
  for (const sec of host.querySelectorAll('section')) {
    const name = sec.querySelector('h3').textContent.replace(' · 单选', ''); order.push(name);
    sections[name] = [...sec.querySelectorAll('button')].map(b => b.textContent).filter(t => t !== '＋' && t !== '−');
  }
  return { order, sections };
}
const view = {}; for (const [k, v] of Object.entries(papers)) view[k] = v && await panel(v);
step('h.papersFound', Object.values(papers).every(Boolean), Object.fromEntries(Object.entries(papers).map(([k, v]) => [k, v?.id])));
const cats = v => v.order.filter(n => !['领域', 'CCF · 内置目录'].some(x => n.startsWith(x)));
step('h.categoryOrderInbox', JSON.stringify(cats(view.inbox)) === JSON.stringify(['状态', '标记', '任务', '输入', '方法', '议题', '类型']), cats(view.inbox));
step('h.markUnderStatus', cats(view.network).indexOf('标记') === cats(view.network).indexOf('状态') + 1);
step('h.inboxShowsAll', Object.keys(view.inbox.sections).length >= 8 && view.inbox.sections['方法'].length === app.presets().groups.find(g => g.id === 'method').options.length);
step('h.networkVsLLM', view.network.sections['任务']?.includes('入侵检测') && !view.network.sections['方法'].includes('推理与思维链')
  && view.llm.sections['方法'].includes('推理与思维链') && !view.llm.sections['方法'].includes('LLM'));
step('h.hiddenGroups', !('任务' in view.ml.sections) && !('输入' in view.llm.sections) && !('输入' in view.ml.sections) && '类型' in view.llm.sections && '标记' in view.llm.sections);
step('h.visionVsML', view.vision.sections['方法'].includes('视觉语言模型') && !view.ml.sections['方法'].includes('视觉语言模型') && view.ml.sections['方法'].includes('度量与原型学习'),
  { vision: view.vision.sections['方法'], ml: view.ml.sections['方法'] });

// quality mark is exclusive
const gm = app.groups().find(x => x.id === 'mark'), q = papers.network, qBefore = snap(q);
await app.run(() => app.editTags([q.id], gm, '核心', 'add'));
const t1 = q.getTags().map(x => x.tag);
await app.run(() => app.editTags([q.id], gm, '水', 'add'));
const t2 = q.getTags().map(x => x.tag);
step('i.markExclusive', t1.includes('#核心') && t2.includes('#水') && !t2.includes('#核心'), { t1: t1.filter(x => !x.startsWith('#等级')), t2: t2.filter(x => !x.startsWith('#等级')) });
await app.run(() => app.undo()); await app.run(() => app.undo());
step('i.markUndo', JSON.stringify(snap(q)) === JSON.stringify(qBefore));

// rename an option's tag (plan -> apply), and a colored one
const itemWith = async tag => Zotero.DB.columnQueryAsync('SELECT itemID FROM itemTags JOIN tags USING(tagID) WHERE name = ?', [tag]);
const ti = new Zotero.Item('journalArticle'); ti.setField('title', '__rt tagged paper'); ti.addTag('#方法/元学习'); await ti.saveTx();   // the library copy may hold no 元学习 papers
const metaBefore = await itemWith('#方法/元学习');
const clone = o => JSON.parse(JSON.stringify(o));
let next = clone(app.presets()); next.groups.find(x => x.id === 'method').options.find(o => o.tag === '方法/元学习').tag = '方法/元学习改';
let plan = await app.vocab.plan(next, [{ from: '方法/元学习', to: '方法/元学习改' }]);
step('j.renamePlan', plan.tagRenames.length === 1 && plan.tagRenames[0].count === metaBefore.length && metaBefore.length >= 1 && !plan.removed.length, plan);
await app.run(() => app.vocab.apply(next, plan));
const metaAfter = await itemWith('#方法/元学习改');
step('j.tagRenamedInLibrary', JSON.stringify(metaAfter) === JSON.stringify(metaBefore) && (await itemWith('#方法/元学习')).length === 0
  && app.presets().groups.find(x => x.id === 'method').options.some(o => o.tag === '方法/元学习改'));
// colored option renamed: color follows, old name loses it
next = clone(app.presets()); next.groups.find(x => x.id === 'mark').options[0] = { label: '重点', tag: '重点', color: '#E04646' };
plan = await app.vocab.plan(next, [{ from: '核心', to: '重点' }]);
await app.run(() => app.vocab.apply(next, plan));
step('j.coloredRename', colorList().join() === ['#状态/在读', '#状态/精读', '#重点', '#水', '#__mine'].join(), colorList());
// deleting an option still in use warns and does not delete library tags
next = clone(app.presets()); next.groups.find(x => x.id === 'method').options = next.groups.find(x => x.id === 'method').options.filter(o => o.tag !== '方法/元学习改');
plan = await app.vocab.plan(next, []);
step('j.deleteWarns', plan.removed.length === 1 && plan.removed[0].tag === '方法/元学习改' && plan.removed[0].count === metaBefore.length && /仍在使用/.test(app.vocab.describe(plan)), plan.removed);
// collection rename
const mlId = ml.id; next = clone(app.presets()); next.domains.find(d => d.id === 'ml').collection = '30 ML';
plan = await app.vocab.plan(next, [], [{ from: '30 机器学习', to: '30 ML' }]);
await app.run(() => app.vocab.apply(next, plan));
step('k.collectionRenamed', Zotero.Collections.get(mlId).name === '30 ML' && app.presets().domains.find(d => d.id === 'ml').collection === '30 ML');
let clash = false; try { await app.vocab.plan(next, [], [{ from: '30 ML', to: '10 网络流量安全' }]); } catch (e) { clash = true; }
step('k.collectionClashRejected', clash);

// panel "+"
// Services.prompt is an XPCOM object (its methods cannot be replaced), so the whole property is swapped for a stub.
const prompts = [], confirms = [], origPromptDesc = Object.getOwnPropertyDescriptor(Services, 'prompt');
Object.defineProperty(Services, 'prompt', { configurable: true, value: {
  prompt: (win, title, text, val) => { prompts.push(text); val.value = '测试议题'; return true; },
  confirm: (win, title, text) => { confirms.push(text); return true; } } });
st.ids = [papers.vision.id]; await app.render(w);
const issueSec = [...host.querySelectorAll('section')].find(sec => sec.querySelector('h3').textContent === '议题');
[...issueSec.querySelectorAll('button')].find(b => b.textContent === '＋').click();
for (let i = 0; i < 30 && !app.presets().groups.find(x => x.id === 'issue').options.some(o => o.label === '测试议题'); i++) await wait(200);
await app.tail; await wait(300);
const added = app.presets().groups.find(x => x.id === 'issue').options.find(o => o.label === '测试议题');
step('l.plusAddsOption', added && added.tag === '议题/测试议题' && JSON.stringify(added.domains) === '["vision"]' && /视觉与多模态/.test(prompts[0]), { added, prompt: prompts[0] });
step('l.plusShowsInPanel', (await panel(papers.vision)).sections['议题'].includes('测试议题') && !(await panel(papers.network)).sections['议题'].includes('测试议题'));
step('l.plusInboxMeansAll', (await (async () => { await app.run(() => app.vocab.addOption('method', '#测试全域', [])); return app.presets().groups.find(x => x.id === 'method').options.find(o => o.label === '测试全域'); })())?.domains === undefined);
let dup = false; try { await app.vocab.addOption('issue', '测试议题', []); } catch (e) { dup = true; }
step('l.plusDuplicateRejected', dup);

// settings editor (preferences.js loaded into the main window with the pane's element ids)
const mk = (name, id, parent = doc.documentElement) => { const n = doc.createElementNS(xhtml, name); n.id = id; parent.append(n); return n; };
const root = mk('div', 'research-tags-groups'), saveB = mk('button', 'research-tags-save'), resetB = mk('button', 'research-tags-reset'), msg = mk('p', 'research-tags-status');
Services.scriptloader.loadSubScript(app.rootURI + 'preferences.js', w);
await wait(300);
const rows = () => [...root.querySelectorAll('[data-oi]')];
const grpBox = label => [...root.querySelectorAll('[data-gi]')].find(b => b.querySelector('[data-field=glabel]').value === label);
const setv = (node, v) => { node.value = v; node.dispatchEvent(new w.Event('change', { bubbles: true })); };
const clickBtn = (scope, action, n = 0) => scope.querySelectorAll(`button[data-action=${action}]`)[n].click();
const save = async () => { saveB.click(); for (let i = 0; i < 25; i++) { await wait(200); if (/已保存|失败|取消/.test(msg.textContent)) break; } await app.tail; return msg.textContent; };
const groupLabels = () => [...root.querySelectorAll('[data-gi] [data-field=glabel]')].map(i => i.value);
step('m.editorRenders', groupLabels().join() === '状态,标记,任务,输入,方法,议题,类型' && root.querySelectorAll('[data-di]').length === 6, groupLabels());
step('m.editorShowsPlusOption', rows().some(r => r.querySelector('[data-field=label]').value === '测试议题'));
// domain checkboxes reflect option domains: 入侵检测 -> network+system
const intr = rows().find(r => r.querySelector('[data-field=label]').value === '入侵检测');
step('m.domainCheckboxes', [...intr.querySelectorAll('input[data-domain]')].filter(b => b.checked).map(b => b.dataset.domain).join() === 'network,system');
// edit: rename the tag of 测试全域, change its domain checkboxes and add a color, move 标记 category down then up
const wide = rows().find(r => r.querySelector('[data-field=label]').value === '测试全域');
setv(wide.querySelector('[data-field=tag]'), '方法/测试全域改');
wide.querySelector('input[data-domain=ml]').checked = true;
wide.querySelector('[data-field=colorOn]').checked = true; wide.querySelector('[data-field=color]').value = '#00aa00';
clickBtn(grpBox('标记'), 'down-group');
step('m.moveGroup', groupLabels().join() === '状态,任务,标记,输入,方法,议题,类型', groupLabels());
clickBtn(grpBox('标记'), 'up-group');
// new category with an option, new domain with the checkbox appearing in every option row
clickBtn(root, 'add-group');
const nb = grpBox('新类别'); setv(nb.querySelector('[data-field=glabel]'), '实验'); setv(nb.querySelector('[data-field=prefix]'), '实验/');
clickBtn(grpBox('实验'), 'add-option');
setv(grpBox('实验').querySelector('[data-oi] [data-field=label]'), '消融');
clickBtn(root, 'add-domain');
const nd = [...root.querySelectorAll('[data-di]')].at(-1); setv(nd.querySelector('[data-field=label]'), '新领'); setv(nd.querySelector('[data-field=collection]'), '95 新领');
step('m.newDomainCheckbox', rows().every(r => r.querySelectorAll('input[data-domain]').length === 7));
const r1 = await save();
const P = app.presets(), wideOpt = P.groups.find(x => x.id === 'method').options.find(o => o.label === '测试全域');
step('m.saveStructure', /已保存/.test(r1) && wideOpt.tag === '方法/测试全域改' && JSON.stringify(wideOpt.domains) === '["ml"]' && wideOpt.color === '#00AA00'
  && P.groups.map(x => x.id).join().startsWith('status,mark,') && P.groups.at(-1).prefix === '实验/' && P.groups.at(-1).options[0].tag === '实验/消融' && P.domains.at(-1).collection === '95 新领', { r1, wideOpt, last: P.groups.at(-1) });
step('m.colorFromEditor', colorsOf().some(c => c.name === '#方法/测试全域改' && c.color.toUpperCase() === '#00AA00'), colorList());
// rename a tag in use through the editor: needs the confirm dialog (stubbed to accept) and renames in the library
const metaRow = rows().find(r => r.querySelector('[data-field=tag]').value === '方法/元学习改');
confirms.length = 0; setv(metaRow.querySelector('[data-field=tag]'), '方法/元学习');
const r2 = await save();
step('m.renameViaEditor', /已保存/.test(r2) && (await itemWith('#方法/元学习')).join() === metaBefore.join() && (await itemWith('#方法/元学习改')).length === 0 && /方法\/元学习改 → 方法\/元学习（\d+ 篇）/.test(confirms[0] || ''), { r2, confirm: confirms[0] });
// domain collection rename through the editor
const mlRow = [...root.querySelectorAll('[data-di]')].find(r => r.querySelector('[data-field=collection]').value === '30 ML');
setv(mlRow.querySelector('[data-field=collection]'), '30 机器学习');
const r3 = await save();
step('m.collectionRenameViaEditor', /已保存/.test(r3) && Zotero.Collections.get(mlId).name === '30 机器学习', r3);
// delete an option in use -> confirm lists it, library tag stays
const r4row = rows().find(r => r.querySelector('[data-field=tag]').value === '方法/元学习');
clickBtn(r4row, 'delete-option'); confirms.length = 0;
const r4 = await save();
step('m.deleteInUseKeepsTag', /已保存/.test(r4) && /方法\/元学习（\d+ 篇）/.test(confirms[0] || '') && (await itemWith('#方法/元学习')).length === metaBefore.length
  && !app.presets().groups.some(x => x.options.some(o => o.tag === '方法/元学习')), { r4, confirm: confirms[0] });
// validation failure is reported, nothing saved
setv(rows()[0].querySelector('[data-field=tag]'), '状态/精读');   // duplicate tag
const r5 = await save();
step('m.validationError', /保存失败/.test(r5), r5);
// restore default vocabulary
resetB.click(); for (let i = 0; i < 25 && !/已恢复/.test(msg.textContent); i++) await wait(200); await app.tail;
step('m.reset', /已恢复/.test(msg.textContent) && !app.setting('presets', '') && JSON.stringify(app.presets()) === JSON.stringify(app.defaults) && groupLabels().join() === '状态,标记,任务,输入,方法,议题,类型');
await wait(300);
step('m.resetColors', colorList().join() === ['#状态/在读', '#状态/精读', '#核心', '#水', '#__mine'].join(), colorList());
for (const n of [root, saveB, resetB, msg]) n.remove();
Object.defineProperty(Services, 'prompt', origPromptDesc);
// the inbox/domain collections the test touched are back to their names; remove the test collection created by "95 新领" (never created) and the test color
await Zotero.Tags.setColor(lib, '#__mine', false);
step('n.collectionsRestored', Zotero.Collections.getByLibrary(lib).filter(c => !c.parentID).map(c => c.name).sort().join() === top.map(c => c.name).sort().join());

// cleanup this run's artifacts
await ni.eraseTx(); await ni2.eraseTx(); await ti.eraseTx();
const rankEnd = await countRank();
step('f.rankTagsUnchanged', rankEnd === rankBefore, { before: rankBefore, end: rankEnd });
await addon.uninstall();
step('a.uninstall', !Zotero.ResearchTags);
return { allOk: Object.values(R).every(v => v.ok), R };

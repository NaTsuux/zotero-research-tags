// Headless Zotero sandbox integration test for 0.4.0 (run via sandbox/run.sh, body of an async function).
//   RT_XPI=<path to xpi> ./run.sh <this file> out.json     (RT_XPI defaults to dist/zotero-research-tags-0.4.0.xpi in this repo)
// The library must be a throwaway copy that already has the 00/10/.../90 top-level collections; run reset-data.sh afterwards.
const R = {}, step = (name, ok, detail) => { R[name] = { ok: !!ok, ...(detail === undefined ? {} : { detail }) }; };
const wait = ms => Zotero.Promise.delay(ms);
const lib = Zotero.Libraries.userLibraryID;
const countRank = () => Zotero.DB.valueQueryAsync("SELECT COUNT(*) FROM itemTags JOIN tags USING(tagID) WHERE name LIKE ? OR name LIKE ?", ['#等级/%', '等级/%']);
const rankBefore = await countRank();

// a. install
const xpi = Services.env.get('RT_XPI') || PathUtils.join(PathUtils.parent(PathUtils.parent(Services.env.get('SANDBOX_SCRIPT'))), 'dist', 'zotero-research-tags-0.4.0.xpi');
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
app.setSetting('metadata.auto', false); app.setSetting('etherealPrefix', true);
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

// cleanup this run's artifacts
await ni.eraseTx(); await ni2.eraseTx();
const rankEnd = await countRank();
step('f.rankTagsUnchanged', rankEnd === rankBefore, { before: rankBefore, end: rankEnd });
await addon.uninstall();
step('a.uninstall', !Zotero.ResearchTags);
return { allOk: Object.values(R).every(v => v.ok), R };

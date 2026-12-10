/* Zotero runtime adapter. Loaded in the bootstrap scope. */
var ResearchTagsApp = class {
  constructor(rootURI) {
    this.rootURI = rootURI;
    this.core = ResearchTagsCore;
    this.defaults = ResearchTagsData.presets;
    this.catalog = new this.core.Catalog(ResearchTagsData.catalog, ResearchTagsData.aliases);
    this.windows = new Map(); this.records = {}; this.metadataRecords = {}; this.pending = new Map();
    this.suppress = new Set(); this.history = []; this.tail = Promise.resolve();
    this.alive = false;
    this.pref = 'extensions.research-tags.';
    this.statePath = PathUtils.join(Services.dirsvc.get('ProfD', Ci.nsIFile).path, 'research-tags-state.json');
    this.metadata = new ResearchTagsMetadata(this);
    this.vocab = new ResearchTagsVocab(this);
    this.metaCore = ResearchTagsMeta;
  }
  setting(name, fallback) {
    const v = Zotero.Prefs.get(this.pref + name, true); return v === undefined ? fallback : v;
  }
  setSetting(name, value) { Zotero.Prefs.set(this.pref + name, value, true); }
  tagPrefix() { return this.setting('etherealPrefix', true) ? '#' : ''; }
  decorateTag(tag) { return this.core.decorate(tag, this.tagPrefix()); }
  presets() {
    const custom = this.setting('presets', '');
    try {
      const parsed = custom ? JSON.parse(custom) : this.defaults;
      if (parsed.schemaVersion !== 2) { Zotero.debug('research-tags: 忽略旧版(v1)自定义词表，使用默认词表'); return this.defaults; }
      return this.core.validatePresets(parsed);
    } catch (e) { Zotero.logError(e); return this.defaults; }
  }
  groups() { return this.presets().groups; }
  async start() {
    if (Zotero.Prefs.get(this.pref + 'autoCCF', true) === undefined) this.setSetting('autoCCF', true);
    if (Zotero.Prefs.get(this.pref + 'etherealPrefix', true) === undefined) this.setSetting('etherealPrefix', true);
    for (const [name, value] of [['metadata.auto', true], ['metadata.overwrite', true], ['metadata.pdf', true],
      ['metadata.email', ''], ['metadata.similarity', '0.7'], ['metadata.sources', 'dblp,crossref,openalex,semanticscholar,openreview']]) {
      try { if (Zotero.Prefs.get(this.pref + name, true) === undefined) this.setSetting(name, value); }
      catch (e) { Zotero.logError(e); }
    }
    // Upgrade the previous default, preserving deliberately customized source selections.
    if (!this.setting('metadata.publicationSourcesMigrated', false)) {
      if (this.setting('metadata.sources', '') === 'crossref,openalex,semanticscholar,openreview') {
        this.setSetting('metadata.sources', 'dblp,crossref,openalex,semanticscholar,openreview');
      }
      this.setSetting('metadata.publicationSourcesMigrated', true);
    }
    try {
      const state = await IOUtils.readJSON(this.statePath);
      this.records = state.records || {};
      this.metadataRecords = state.metadata || {};
      this.metadata.metaBatches = Array.isArray(state.metaBatches) ? state.metaBatches : [];
      // v0.1 records stored CCF/A; normalize them to the current logical tag.
      for (const record of Object.values(this.records)) {
        const normalized = record.ownedTag && this.core.normalizeCCF(record.ownedTag);
        if (normalized && normalized !== record.ownedTag) record.ownedTag = normalized;
      }
    } catch (e) { if (e.name !== 'NotFoundError') Zotero.logError(e); }
    this.alive = true;
    this.observer = Zotero.Notifier.registerObserver({ notify: (event, type, ids) => {
      if (!this.alive || type !== 'item' || !['add', 'modify'].includes(event)) return;
      if (event === 'add') this.inboxLater(ids.map(Number));
      const autoCCF = this.setting('autoCCF', true), autoMeta = this.metadata.auto();
      if (!autoCCF && !autoMeta) return;
      for (const id of ids) if (!this.suppress.has(Number(id))) this.schedule(Number(id));
    } }, ['item'], 'research-tags');
    for (const w of Zotero.getMainWindows()) this.attach(w);
    this.vocab.syncColors().catch(e => Zotero.logError(e));
    await Zotero.PreferencePanes.register({
      pluginID: 'research-tags@natsuu.local', id: 'research-tags-preferences', label: '科研标签',
      src: this.rootURI + 'preferences.xhtml', scripts: [this.rootURI + 'preferences.js'],
      stylesheets: [this.rootURI + 'preferences.css']
    });
  }
  async stop() {
    this.alive = false;
    Zotero.Notifier.unregisterObserver(this.observer);
    for (const { win, timer } of this.pending.values()) win.clearTimeout(timer);
    this.pending.clear();
    // A hung network request must never block Zotero shutdown; stop waiting after a short grace period.
    await Promise.race([this.tail.catch(() => {}), Zotero.Promise.delay(2000)]);
    for (const w of [...this.windows.keys()]) this.detach(w);
  }
  run(fn) {
    const promise = this.tail.then(() => {
      if (!this.alive) throw new Error('插件已停用');
      return fn();
    });
    this.tail = promise.catch(e => Zotero.logError(e)); return promise;
  }
  async persist() { await IOUtils.writeJSON(this.statePath, { schemaVersion: 3, records: this.records, metadata: this.metadataRecords, metaBatches: this.metadata.metaBatches }, { tmpPath: this.statePath + '.tmp' }); }
  itemKey(item) { return item.libraryID + '/' + item.key; }
  venueFields(item) {
    const f = name => { try { return item.getField(name) || ''; } catch (_) { return ''; } };
    return { itemType: Zotero.ItemTypes.getName(item.itemTypeID), publicationTitle: f('publicationTitle'),
      journalAbbreviation: f('journalAbbreviation'), proceedingsTitle: f('proceedingsTitle'), conferenceName: f('conferenceName') };
  }
  fingerprint(item) { return JSON.stringify(this.venueFields(item)); }
  // True when a journal/conference venue is filled in, i.e. the item looks formally published.
  // Preprint-only repositories do not count as a published venue.
  hasPublication(meta) {
    const fields = [meta.publicationTitle, meta.journalAbbreviation, meta.proceedingsTitle, meta.conferenceName].filter(v => v && String(v).trim());
    if (!fields.length) return false;
    return fields.some(v => !/arxiv|biorxiv|preprint|ssrn|researchgate|zenodo|osf/i.test(v));
  }
  editable(item) { return item && item.isRegularItem() && !item.deleted && !!Zotero.Libraries.get(item.libraryID)?.editable; }
  async resolve(ids) {
    const found = new Map(); let skipped = 0;
    for (const id of ids) {
      let item = await Zotero.Items.getAsync(id);
      // An annotation -> attachment -> parent paper can require two hops.
      for (let n = 0; item && !item.isRegularItem() && item.parentItemID && n < 3; n++) item = await Zotero.Items.getAsync(item.parentItemID);
      if (this.editable(item)) found.set(item.id, item); else skipped++;
    }
    return { items: [...found.values()], skipped };
  }
  schedule(id) {
    const win = Zotero.getMainWindow(); if (!win || win.closed) return;
    const old = this.pending.get(id); if (old) old.win.clearTimeout(old.timer);
    const timer = win.setTimeout(async () => {
      this.pending.delete(id);
      if (!this.alive) return;
      const item = await Zotero.Items.getAsync(id);
      if (!this.editable(item)) return;
      const key = this.itemKey(item);
      // Metadata completion may hit the network, so it runs outside the serialized queue.
      // CCF classification waits for it so a corrected venue is matched in the same pass.
      if (this.metadata.auto() && !this.metadataRecords[key]?.locked) {
        try { const result = await this.metadata.repairItem(item); if (result.status === 'applied') this.refreshAll(); }
        catch (e) { Zotero.logError(e); }
      }
      if (!this.alive) return;
      this.run(async () => {
        if (!this.setting('autoCCF', true)) return;
        if (this.records[key]?.fingerprint === this.fingerprint(item)) return;
        await this.classify([item]); this.refreshAll();
      }).catch(() => {});
    }, 1600);
    this.pending.set(id, { win, timer });
  }
  async saveChanges(changes, label, remember = true) {
    if (!changes.length) return 0;
    for (const c of changes) this.suppress.add(c.item.id);
    try {
      await Zotero.DB.executeTransaction(async () => {
        for (const c of changes) { if (c.after) c.item.setTags(c.after); if (c.colAfter) c.item.setCollections(c.colAfter); await c.item.save(); }
      });
    } catch (e) {
      // Restore in-memory state after transaction rollback.
      for (const c of changes) await c.item.reload();
      throw e;
    } finally { for (const c of changes) this.suppress.delete(c.item.id); }
    if (remember) {
      this.history.push({ label, changes: changes.map(c => ({ id: c.item.id, before: c.before, after: c.after, colBefore: c.colBefore, colAfter: c.colAfter, ccf: c.ccf })) });
      if (this.history.length > 30) this.history.shift();
    }
    return changes.length;
  }
  async editTags(ids, group, tag, action) {
    const { items, skipped } = await this.resolve(ids);
    const changes = items.map(item => ({ item, before: this.core.tagsSorted(item.getTags()),
      after: this.core.tagEdit(item.getTags(), group, tag, action, this.tagPrefix()) }))
      .filter(c => JSON.stringify(c.before) !== JSON.stringify(c.after));
    const n = await this.saveChanges(changes, action === 'add' ? '添加 ' + this.decorateTag(tag) : '移除 ' + this.decorateTag(tag));
    return `已修改 ${n} 篇${skipped ? `；跳过 ${skipped} 个不可编辑或无父论文条目` : ''}`;
  }
  topNames(item) {
    return item.getCollections().map(id => Zotero.Collections.get(id)).filter(c => c && !c.parentID).map(c => c.name);
  }
  placementOf(item) { return this.core.placement(this.topNames(item), this.presets()); }
  async ensureCollection(libraryID, name) {
    const found = Zotero.Collections.getByLibrary(libraryID).find(c => !c.parentID && c.name === name);
    if (found) return found.id;
    const c = new Zotero.Collection({ libraryID, name }); await c.saveTx(); return c.id;
  }
  // Moves papers into the collection of a domain (or the inbox) and out of the other managed collections.
  async editDomain(ids, target) {
    const { items, skipped } = await this.resolve(ids); const presets = this.presets(), changes = [];
    for (const item of items) {
      const own = item.getCollections().map(id => Zotero.Collections.get(id));
      const names = own.filter(c => c && !c.parentID).map(c => c.name);
      const plan = this.core.collectionPlan(names, target, presets);
      if (!plan.add.length && !plan.remove.length) continue;
      const colBefore = item.getCollections();
      const gone = new Set(own.filter(c => c && !c.parentID && plan.remove.includes(c.name)).map(c => c.id));
      const colAfter = colBefore.filter(id => !gone.has(id));
      for (const name of plan.add) colAfter.push(await this.ensureCollection(item.libraryID, name));
      changes.push({ item, colBefore, colAfter });
    }
    const label = target === 'inbox' ? presets.inbox : presets.domains.find(d => d.id === target).label;
    const n = await this.saveChanges(changes, '归档到 ' + label);
    return `已归档 ${n} 篇到「${label}」${skipped ? `；跳过 ${skipped} 个不可编辑或无父论文条目` : ''}`;
  }
  // A newly added paper that nobody filed into a collection goes to the inbox.
  inboxLater(ids) {
    Zotero.Promise.delay(2500).then(() => this.run(async () => {
      const inbox = this.presets().inbox, changes = [];
      for (const id of ids) {
        const item = await Zotero.Items.getAsync(id);
        if (!this.editable(item) || item.libraryID !== Zotero.Libraries.userLibraryID || item.getField('title') === 'Addon Item') continue;
        if (item.getCollections().length) continue;
        const colId = await this.ensureCollection(item.libraryID, inbox);
        changes.push({ item, colBefore: [], colAfter: [colId] });
      }
      await this.saveChanges(changes, '新增论文进入收件箱', false);
    })).catch(e => Zotero.logError(e));
  }
  async healthScan() {
    const lib = Zotero.Libraries.userLibraryID;
    const regular = (await Zotero.Items.getAll(lib, true)).filter(i => i.isRegularItem() && !i.deleted);
    await Zotero.Items.loadDataTypes(regular, ['itemData', 'tags', 'collections']);
    const items = regular.filter(i => i.getField('title') !== 'Addon Item');
    return { total: items.length, ...this.core.healthCheck(items.map(i => ({ id: i.id, collections: this.topNames(i), tags: i.getTags().map(t => t.tag) })), this.presets()) };
  }
  async undo() {
    const op = this.history.at(-1); if (!op) return '没有可撤销的操作';
    const changes = [], conflicts = [];
    for (const c of op.changes) {
      const item = await Zotero.Items.getAsync(c.id);
      if (!this.editable(item)) { conflicts.push(c.id); continue; }
      const change = { item, ccf: c.ccf };
      if (c.after) {
        const patch = this.core.undoPatch(item.getTags(), c.before, c.after);
        if (!patch.ok) { conflicts.push(c.id); continue; }
        Object.assign(change, { before: item.getTags(), after: patch.tags });
      }
      if (c.colAfter) {
        const patch = this.core.collectionUndo(item.getCollections(), c.colBefore, c.colAfter);
        if (!patch.ok) { conflicts.push(c.id); continue; }
        Object.assign(change, { colBefore: item.getCollections(), colAfter: patch.collections });
      }
      changes.push(change);
    }
    if (conflicts.length) return `${conflicts.length} 篇已被修改或不可编辑，撤销取消，未覆盖后续更改`;
    await this.saveChanges(changes, '', false); this.history.pop();
    for (const c of changes) if (c.ccf) {
      this.records[this.itemKey(c.item)] = { fingerprint: this.fingerprint(c.item), status: 'locked', locked: true, reason: '已撤销 CCF 操作；解锁后可重新识别' };
    }
    if (changes.some(c => c.ccf)) await this.persist();
    return `已撤销：${op.label}`;
  }
  async classify(items) {
    const changes = [], records = []; const summary = { applied: 0, matched: 0, unknown: 0, pending: 0, locked: 0 };
    for (const item of items) {
      if (!this.editable(item)) continue;
      const k = this.itemKey(item), prior = this.records[k], fingerprint = this.fingerprint(item);
      const meta = this.venueFields(item);
      const result = this.catalog.match(meta);
      // Only venues that can carry a CCF rank receive the fallback.
      const allowFallback = ['journalArticle', 'conferencePaper', 'preprint'].includes(meta.itemType);
      // A published venue that is simply absent from the catalog is still a real publication:
      // mark it CCFD instead of "未知". Only items with no published venue stay unknown.
      const published = this.hasPublication(meta);
      const fallback = published ? this.core.ccfTagFor('D') : '等级/未知';
      const plan = this.core.ccfPlan(item.getTags(), result, prior, fingerprint, { prefix: this.tagPrefix(), allowFallback, fallback });
      if (plan.status === 'locked') { summary.locked++; continue; }
      const rec = { fingerprint, status: plan.status, version: this.catalog.data.version, checkedAt: new Date().toISOString(),
        reason: plan.reason || (published && result.status === 'unmatched' ? '已发表载体不在 CCF 目录，自动标记为 CCFD' : result.reason) || '',
        ownedTag: prior?.ownedTag || null, locked: false };
      if (plan.status === 'apply') {
        Object.assign(rec, { status: result.status, ownedTag: plan.ownedTag });
        if (result.status === 'matched') { rec.entryID = result.entry.id; rec.evidence = result.evidence; summary.matched++; }
        else summary.unknown++;
        const before = this.core.tagsSorted(item.getTags());
        if (JSON.stringify(before) !== JSON.stringify(plan.tags)) { changes.push({ item, before, after: plan.tags, ccf: true }); summary.applied++; }
      } else { summary.pending++; }
      records.push([k, rec]);
    }
    await this.saveChanges(changes, 'CCF 自动匹配');
    for (const [k, r] of records) this.records[k] = r;
    await this.persist(); return summary;
  }
  async manualCCF(ids, entry) {
    const { items } = await this.resolve(ids); const changes = [];
    for (const item of items) {
      const before = this.core.tagsSorted(item.getTags());
      const after = this.core.ccfManual(item.getTags(), entry.rank, this.tagPrefix());
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ item, before, after, ccf: true });
    }
    await this.saveChanges(changes, '手动确认 CCF');
    for (const item of items) this.records[this.itemKey(item)] = { fingerprint: this.fingerprint(item), status: 'manual', locked: true,
      ownedTag: null, level: entry.rank, entryID: entry.id, version: this.catalog.data.version, checkedAt: new Date().toISOString(), evidence: ['用户手动确认'] };
    await this.persist(); return `已确认 ${items.length} 篇为 ${this.core.ccfTagFor(entry.rank)}，并锁定自动更新`;
  }
  async manualLevel(ids, level) {
    const { items } = await this.resolve(ids); const changes = [];
    for (const item of items) {
      const before = this.core.tagsSorted(item.getTags());
      const after = this.core.ccfManual(item.getTags(), level, this.tagPrefix());
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ item, before, after, ccf: true });
    }
    await this.saveChanges(changes, '手动设置 CCF 等级');
    for (const item of items) this.records[this.itemKey(item)] = { fingerprint: this.fingerprint(item), status: 'manual', locked: true,
      ownedTag: null, level, version: this.catalog.data.version, checkedAt: new Date().toISOString(), evidence: ['用户手动选择等级'] };
    await this.persist(); return `已将 ${items.length} 篇设为 ${this.decorateTag(this.core.ccfTagFor(level))}，并锁定自动更新`;
  }
  async setLocked(ids, locked) {
    const { items } = await this.resolve(ids);
    for (const item of items) {
      const k = this.itemKey(item); this.records[k] = { ...this.records[k], locked, fingerprint: locked ? this.fingerprint(item) : null };
    }
    await this.persist(); return locked ? '已锁定所选论文的自动更新' : '已解锁；点击“识别所选”重新检查';
  }
  attach(win) {
    if (!this.alive || this.windows.has(win)) return;
    const doc = win.document, toolbar = doc.getElementById('zotero-items-toolbar'); if (!toolbar) return;
    const anchor = doc.getElementById('zotero-tb-search');
    const makeButton = (id, label, tip, fn) => {
      const b = doc.createXULElement('toolbarbutton');
      b.id = id; b.setAttribute('label', label); b.setAttribute('tooltiptext', tip);
      b.setAttribute('style', 'min-width:84px; padding:4px 10px; margin-inline:4px; white-space:nowrap; flex:0 0 auto;');
      b.addEventListener('command', fn); toolbar.insertBefore(b, anchor);
      return b;
    };
    const makePanel = (id) => {
      const panel = doc.createXULElement('panel'); panel.id = id; panel.setAttribute('noautohide', 'true');
      panel.setAttribute('type', 'arrow'); panel.setAttribute('orient', 'vertical');
      const host = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div'); host.className = 'rt-host'; panel.append(host);
      (doc.getElementById('mainPopupSet') || doc.documentElement).append(panel);
      return { panel, host };
    };
    const button = makeButton('research-tags-button', '归档', '归档、标签与 CCF · Ctrl/⌘+Shift+Y', () => this.open(win));
    const metaButton = makeButton('research-tags-metadata-button', '元数据补全', '自动补全与规范化题录 · Ctrl/⌘+Shift+M', () => this.openMeta(win));
    const { panel, host } = makePanel('research-tags-panel');
    const { panel: metaPanel, host: metaHost } = makePanel('research-tags-metadata-panel');
    const style = doc.createElementNS('http://www.w3.org/1999/xhtml', 'link'); style.setAttribute('rel', 'stylesheet'); style.setAttribute('href', this.rootURI + 'style.css'); doc.documentElement.append(style);
    const menu = doc.createXULElement('menuitem'); menu.setAttribute('label', '归档与标签…'); menu.addEventListener('command', () => this.open(win));
    doc.getElementById('zotero-itemmenu')?.append(menu);
    const metaMenu = doc.createXULElement('menuitem'); metaMenu.setAttribute('label', '补全元数据…'); metaMenu.addEventListener('command', () => this.openMeta(win));
    doc.getElementById('zotero-itemmenu')?.append(metaMenu);
    const key = e => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === 'y') { e.preventDefault(); this.open(win); }
      else if (k === 'm') { e.preventDefault(); this.openMeta(win); }
    };
    win.addEventListener('keydown', key);
    this.windows.set(win, { button, metaButton, panel, metaPanel, host, metaHost, style, menu, metaMenu, key,
      ids: [], health: null, message: '', busy: false, metaIds: [], metaMessage: '', metaBusy: false });
  }
  detach(win) {
    const state = this.windows.get(win); if (!state) return;
    state.panel.hidePopup(); state.metaPanel.hidePopup();
    for (const name of ['button', 'metaButton', 'panel', 'metaPanel', 'style', 'menu', 'metaMenu']) state[name].remove();
    win.removeEventListener('keydown', state.key); this.windows.delete(win);
  }
  async open(win) {
    const s = this.windows.get(win); if (!s) return;
    const selection = win.ZoteroPane.getSelectedItems().map(i => i.id);
    const { items, skipped } = await this.resolve(selection);
    s.ids = items.map(i => i.id); s.message = skipped ? `跳过 ${skipped} 个不可编辑或无父论文条目` : '';
    await this.render(win); s.panel.openPopup(s.button, 'after_end', 0, 0, false, false);
  }
  async openMeta(win) {
    const s = this.windows.get(win); if (!s) return;
    const selection = win.ZoteroPane.getSelectedItems().map(i => i.id);
    const { items, skipped } = await this.resolve(selection);
    s.metaIds = items.map(i => i.id); s.metaMessage = skipped ? `跳过 ${skipped} 个不可编辑或无父论文条目` : '';
    await this.renderMeta(win); s.metaPanel.openPopup(s.metaButton, 'after_end', 0, 0, false, false);
  }
  refreshAll() {
    for (const [win, s] of this.windows) {
      if (s.panel.state === 'open' && !s.busy) this.render(win).catch(e => Zotero.logError(e));
      if (s.metaPanel.state === 'open' && !s.metaBusy) this.renderMeta(win).catch(e => Zotero.logError(e));
    }
  }
  async action(win, fn) {
    const s = this.windows.get(win); if (!s || s.busy) return;
    s.busy = true; await this.render(win);
    try { s.message = await this.run(fn); }
    catch (e) { s.message = '操作失败：' + e.message; }
    finally { s.busy = false; if (this.windows.has(win)) await this.render(win); }
  }
  async actionMeta(win, fn) {
    const s = this.windows.get(win); if (!s || s.metaBusy) return;
    s.metaBusy = true; await this.renderMeta(win);
    try { s.metaMessage = await this.run(fn); }
    catch (e) { this.metadata.recordError('手动操作', e); s.metaMessage = '操作失败：' + ((e && e.message) || e); }
    finally { s.metaBusy = false; if (this.windows.has(win)) await this.renderMeta(win); }
  }
  async render(win) {
    const s = this.windows.get(win); if (!s) return;
    const { items } = await this.resolve(s.ids); if (!this.windows.has(win)) return;
    const doc = win.document, host = s.host; host.replaceChildren();
    const el = (name, text, parent = host) => { const node = doc.createElementNS('http://www.w3.org/1999/xhtml', name); if (text != null) node.textContent = text; parent.append(node); return node; };
    const btn = (label, parent, fn, disabled = false) => { const b = el('button', label, parent); b.type = 'button'; b.disabled = disabled || s.busy; b.addEventListener('click', fn); return b; };
    // Selection state compares logical tags, so existing unprefixed tags still light up after the # switch.
    const has = (item, tag) => item.getTags().some(t => this.core.stripDecor(t.tag) === tag);
    const presets = this.presets();
    const head = el('div', null); head.className = 'rt-head'; el('strong', `归档 · 已选 ${items.length} 篇`, head);
    btn('关闭', head, () => s.panel.hidePopup());
    el('p', items.length === 1 ? items[0].getField('title') : '操作针对打开面板时选中的论文；切换选择后可重新打开。').className = 'rt-subtitle';
    const status = el('p', s.busy ? '正在保存…' : s.message || '点击领域归档，点击标签添加或移除；状态互斥。'); status.className = 'rt-message'; status.setAttribute('role', 'status');
    const placements = items.map(i => this.placementOf(i));
    const domainSection = el('section'); el('h3', '领域 · 单选', domainSection);
    const domainRow = el('div', null, domainSection); domainRow.className = 'rt-chips';
    for (const [target, label, inTarget] of [['inbox', '收件箱', p => p.inbox], ...presets.domains.map(d => [d.id, d.label, p => p.domains.includes(d.id)])]) {
      const count = placements.filter(inTarget).length;
      const all = items.length > 0 && count === items.length, partial = count > 0 && !all;
      const b = btn(label + (partial ? ` (${count}/${items.length})` : ''), domainRow, () => this.action(win, () => this.editDomain(s.ids, target)), !items.length);
      b.className = all ? 'rt-selected' : partial ? 'rt-partial' : '';
      b.setAttribute('aria-pressed', partial ? 'mixed' : String(all)); b.title = '归入「' + label + '」，并移出其他领域与收件箱';
    }
    for (const group of this.groups()) {
      const present = new Set(items.flatMap(i => i.getTags().map(t => this.core.stripDecor(t.tag))));
      const options = this.core.visibleOptions(group, placements, present);
      if (!options.length) continue;
      const section = el('section'); el('h3', group.label + (group.selection === 'single' ? ' · 单选' : ''), section);
      const row = el('div', null, section); row.className = 'rt-chips';
      for (const option of options) {
        const count = items.filter(i => has(i, option.tag)).length;
        const all = items.length > 0 && count === items.length, partial = count > 0 && !all;
        const b = btn(option.label + (partial ? ` (${count}/${items.length})` : ''), row,
          () => this.action(win, () => this.editTags(s.ids, group, option.tag, all ? 'remove' : 'add')), !items.length);
        b.className = all ? 'rt-selected' : partial ? 'rt-partial' : '';
        b.setAttribute('aria-pressed', partial ? 'mixed' : String(all)); b.title = all ? '从所选论文全部移除' : '给所选论文全部添加';
        if (partial) { const remove = btn('−', row, () => this.action(win, () => this.editTags(s.ids, group, option.tag, 'remove'))); remove.title = '从所选论文全部移除 ' + option.label; }
      }
      // New options default to the domains of the selected papers; a paper in the inbox means all domains.
      const where = placements.some(p => p.inbox || !p.domains.length) ? [] : [...new Set(placements.flatMap(p => p.domains))];
      btn('＋', row, () => {
        const name = { value: '' };
        if (Services.prompt.prompt(win, '新增选项', `在「${group.label}」新增选项（适用：${where.length ? presets.domains.filter(d => where.includes(d.id)).map(d => d.label).join('、') : '所有领域'}）`, name, null, { value: false }))
          this.action(win, () => this.vocab.addOption(group.id, name.value, where));
      }, !items.length).title = '在「' + group.label + '」新增选项';
    }
    const health = el('details'); el('summary', '库体检 · 只读', health); if (s.health) health.open = true;
    btn('扫描用户库', health, () => this.action(win, async () => { s.health = await this.healthScan(); return `已扫描 ${s.health.total} 篇常规条目`; }));
    if (s.health) {
      const labels = [['noPlace', '不在任何领域也不在收件箱'], ['multiDomain', '同时在多个领域'], ['inboxAndDomain', '既在收件箱又在领域'],
        ['unknownTag', '带受管理前缀但不在词表的标签']];
      for (const [key, label] of labels) {
        const ids = s.health[key]; const row = el('div', null, health); row.className = 'rt-chips';
        btn(`${label}：${ids.length}`, row, () => { win.ZoteroPane.selectItems(ids); }, !ids.length);
      }
      el('small', '点击某组会在主窗口选中这些论文；体检不修改任何条目。', health);
    }
    const ccf = el('section'); el('h3', `CCF · 内置目录 ${this.catalog.data.version}`, ccf);
    const controls = el('div', null, ccf); controls.className = 'rt-chips';
    btn('识别所选', controls, () => this.action(win, async () => {
      const { items } = await this.resolve(s.ids); const r = await this.classify(items);
      return `匹配 ${r.matched} 篇，未知 ${r.unknown} 篇，新增/更新 ${r.applied} 篇，待确认 ${r.pending} 篇，锁定 ${r.locked} 篇`;
    }), !items.length);
    btn('锁定', controls, () => this.action(win, () => this.setLocked(s.ids, true)), !items.length);
    btn('解锁', controls, () => this.action(win, () => this.setLocked(s.ids, false)), !items.length);
    el('div', '手动等级 · 选定后锁定自动更新', ccf).className = 'rt-note';
    const levels = el('div', null, ccf); levels.className = 'rt-chips';
    for (const level of this.core.CCF_LEVELS) {
      const tag = this.core.ccfTagFor(level);
      const count = items.filter(i => has(i, tag)).length;
      const all = items.length > 0 && count === items.length, partial = count > 0 && !all;
      const b = btn(level === '未知' ? '未知' : 'CCF' + level, levels,
        () => this.action(win, () => this.manualLevel(s.ids, level)), !items.length);
      b.className = all ? 'rt-selected' : partial ? 'rt-partial' : '';
      b.setAttribute('aria-pressed', partial ? 'mixed' : String(all)); b.title = `将所选论文标记为 ${this.decorateTag(tag)} 并锁定`;
    }
    for (const item of items.slice(0, 6)) {
      const record = this.records[this.itemKey(item)], match = this.catalog.match(this.venueFields(item));
      const entry = record?.entryID && this.catalog.data.entries.find(e => e.id === record.entryID);
      const tags = item.getTags().filter(t => this.core.isCCF(t.tag)).map(t => t.tag).join(', ');
      const line = el('div', null, ccf); line.className = 'rt-result';
      el('strong', item.getField('title'), line);
      el('div', `${tags || '尚无 CCF 标签'}${record?.locked ? ' · 已锁定' : ''}`, line);
      el('small', entry ? `${entry.name} · ${entry.rank} 类 · PDF 第 ${entry.page} 页 · ${record.version}`
        : record?.level ? `手动等级：${record.level} · ${record.version}`
        : record?.reason || (match.status === 'matched' ? `候选：${match.entry.name} · ${match.entry.rank} 类 · 第 ${match.entry.page} 页` : match.reason), line);
      if (record?.status === 'stale') el('small', '载体已变化：旧等级尚未确认', line);
    }
    if (items.length > 6) el('small', `另有 ${items.length - 6} 篇，可单独选中查看详情。`, ccf);
    const manual = el('details', null, ccf); el('summary', '手动搜索目录并确认等级', manual);
    const input = el('input', null, manual); input.placeholder = '输入全名或简称，例如 TIFS、NDSS'; input.type = 'search'; input.className = 'rt-search';
    const results = el('div', null, manual);
    input.addEventListener('input', () => {
      results.replaceChildren();
      for (const entry of this.catalog.search(input.value)) {
        btn(`${entry.acronym || entry.name} · ${entry.rank} · ${entry.kind === 'journal' ? '期刊' : '会议'} · 第${entry.page}页`, results, () => {
          if (Services.prompt.confirm(win, '确认 CCF 载体', `将 ${items.length} 篇论文标记为 ${entry.name}（${this.core.ccfTagFor(entry.rank)}）。这会替换所选论文已有 CCF 等级标签，并锁定自动更新。`)) this.action(win, () => this.manualCCF(s.ids, entry));
        }, !items.length).title = entry.name;
      }
    });
    const prefs = el('details'); el('summary', '设置', prefs);
    btn('打开 Zotero 设置 → 科研标签', prefs, () => Promise.resolve(
      Zotero.Utilities.Internal.openPreferences('research-tags-preferences')).catch(e => Zotero.logError(e)));
    el('p', `词表（类别、选项、领域、颜色）、# 前缀与自动匹配开关都在 Zotero 设置中。来源：${this.catalog.data.sourceFile}；期刊、会议与预印本未匹配时写入“等级/未知”。`, prefs);
    const foot = el('div'); foot.className = 'rt-foot';
    btn('撤销上一步', foot, () => this.action(win, () => this.undo()), !this.history.length);
    el('small', '本地匹配 · 不发送论文内容 · v0.5.0', foot);
  }
  async renderMeta(win) {
    const s = this.windows.get(win); if (!s) return;
    const { items } = await this.resolve(s.metaIds); if (!this.windows.has(win)) return;
    const doc = win.document, host = s.metaHost; host.replaceChildren();
    const el = (name, text, parent = host) => { const node = doc.createElementNS('http://www.w3.org/1999/xhtml', name); if (text != null) node.textContent = text; parent.append(node); return node; };
    const btn = (label, parent, fn, disabled = false) => { const b = el('button', label, parent); b.type = 'button'; b.disabled = disabled || s.metaBusy; b.addEventListener('click', fn); return b; };
    const head = el('div', null); head.className = 'rt-head'; el('strong', `元数据补全 · 已选 ${items.length} 篇`, head);
    btn('关闭', head, () => s.metaPanel.hidePopup());
    el('p', items.length === 1 ? items[0].getField('title') : '操作针对打开面板时选中的论文；切换选择后可重新打开。').className = 'rt-subtitle';
    const status = el('p', s.metaBusy ? '正在查找正式发表版本并补全…' : s.metaMessage || '优先采用正式发表版本；未找到时保留预印本信息。'); status.className = 'rt-message'; status.setAttribute('role', 'status');
    const infos = items.map(item => this.metaCore.completeness(this.metadata.readItem(item)));
    const avg = infos.length ? Math.round(infos.reduce((sum, info) => sum + info.score, 0) / infos.length * 100) : 0;
    el('div', `所选 ${items.length} 篇 · 平均完成度 ${avg}%`, host).className = 'rt-note';
    const controls = el('div', null, host); controls.className = 'rt-chips';
    btn('补全所选', controls, () => this.actionMeta(win, async () => {
      const r = await this.metadata.repair(s.metaIds, { force: true });
      return `补全 ${r.applied} 篇 / ${r.fields} 字段（冲突 ${r.conflicts} 处，可检查变更）；无变化 ${r.complete}，无匹配或有歧义 ${r.noMatch}，锁定 ${r.locked}，错误 ${r.errors}`;
    }), !items.length);
    btn('锁定', controls, () => this.actionMeta(win, () => this.metadata.setLocked(s.metaIds, true)), !items.length);
    btn('解锁', controls, () => this.actionMeta(win, () => this.metadata.setLocked(s.metaIds, false)), !items.length);
    btn('撤销补全', controls, () => this.actionMeta(win, () => this.metadata.undo()), !this.metadata.lastBatch.length && !this.metadata.metaBatches.length);
    const reviewed = items.filter(i => { const r = this.metadataRecords[this.itemKey(i)]; return r && Array.isArray(r.review) && r.review.length; });
    btn('应用全部所选', controls, () => this.actionMeta(win, () => this.metadata.applyReview(reviewed.map(i => this.itemKey(i)))), !reviewed.length);
    for (const item of items.slice(0, 6)) {
      const key = this.itemKey(item);
      const record = this.metadataRecords[key] || {};
      const info = this.metaCore.completeness(this.metadata.readItem(item));
      const block = el('details', null, host); block.className = 'rt-review'; if (record.review && record.review.length) block.open = true;
      const summary = el('summary', null, block);
      el('strong', item.getField('title'), summary);
      el('small', `完成度 ${Math.round(info.score * 100)}%${info.missing.length ? ` · 缺失 ${info.missing.join('、')}` : ''}${record.locked ? ' · 已锁定' : ''}${record.similarity != null ? ` · 相似度 ${record.similarity.toFixed(2)}` : ''}${record.source ? ` · 来源 ${record.source}` : ''}`, summary);
      if (record.reason && record.review?.length) el('small', record.reason, block);
      if (record.review && record.review.length) {
        const fills = record.review.filter(f => f.type === 'fill').length, conflicts = record.review.filter(f => f.type === 'conflict').length;
        el('div', `已补全 ${fills} 处空白${conflicts ? `；${conflicts} 处字段差异，当前选择如下，可逐项调整` : ''}`, block).className = 'rt-note';
        for (const f of record.review) {
          const row = el('div', null, block); row.className = 'rt-review-row ' + (f.type === 'fill' ? 'rt-fill' : 'rt-conflict');
          el('div', `${f.label} · ${f.type === 'fill' ? '已补全' : '冲突'}`, row).className = 'rt-review-label';
          if (f.type === 'fill') {
            el('div', f.newText || '（空）', row).className = 'rt-review-new';
          } else {
            const choice = (value, label, text) => {
              const lab = el('label', null, row); lab.className = 'rt-choice';
              const input = el('input', null, lab); input.type = 'radio'; input.name = `rt-${item.id}-${f.key}`; input.value = value; input.checked = f.choice === value;
              input.addEventListener('change', () => { if (input.checked) this.metadata.setChoice(key, f.key, value); });
              el('span', label + (text || '（空）'), lab);
            };
            choice('new', '新值：', f.newText); choice('old', '原值：', f.oldText);
          }
        }
        btn('应用所选', block, () => this.actionMeta(win, () => this.metadata.applyReview([key])));
      } else {
        el('small', record.status ? `状态 ${record.status}${record.source ? ` · 来源 ${record.source}` : ''}${record.reason ? ` · ${record.reason}` : ''}` : '尚未补全', block);
      }
      if (record.snapshot) btn('还原此篇', block, () => this.actionMeta(win, () => this.metadata.undoItem(key)));
    }
    if (items.length > 6) el('small', `另有 ${items.length - 6} 篇，可单独选中查看详情。`, host);
    const errors = el('details', null, host); el('summary', `错误输出（${this.metadata.errors.length}）`, errors);
    const area = el('textarea', null, errors); area.readOnly = true; area.value = this.metadata.errorReport(); area.className = 'rt-error';
    const errorRow = el('div', null, errors); errorRow.className = 'rt-chips';
    btn('复制错误', errorRow, () => { try { Zotero.Utilities.Internal.copyTextToClipboard(this.metadata.errorReport()); s.metaMessage = '已复制错误输出'; } catch (e) { Zotero.logError(e); } this.renderMeta(win); });
    btn('清空错误', errorRow, () => { this.metadata.clearErrors(); this.renderMeta(win); });
    const prefs = el('details'); el('summary', '设置', prefs);
    btn('打开 Zotero 设置 → 科研标签', prefs, () => Promise.resolve(
      Zotero.Utilities.Internal.openPreferences('research-tags-preferences')).catch(e => Zotero.logError(e)));
    el('p', '来源、礼貌邮箱、自动与覆盖开关都在 Zotero 设置中；只发送题录字段，不上传 PDF。', prefs).className = 'rt-note';
    const foot = el('div'); foot.className = 'rt-foot'; el('small', 'DOI/arXiv/PMID · Crossref/OpenAlex/S2/OpenReview · v0.5.0', foot);
  }
};

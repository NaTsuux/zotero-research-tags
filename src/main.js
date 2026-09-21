/* Zotero runtime adapter. Loaded in the bootstrap scope. */
var ResearchTagsApp = class {
  constructor(rootURI) {
    this.rootURI = rootURI;
    this.core = ResearchTagsCore;
    this.defaults = ResearchTagsData.presets;
    this.catalog = new this.core.Catalog(ResearchTagsData.catalog, ResearchTagsData.aliases);
    this.windows = new Map(); this.records = {}; this.pending = new Map();
    this.suppress = new Set(); this.history = []; this.tail = Promise.resolve();
    this.alive = false;
    this.pref = 'extensions.research-tags.';
    this.statePath = PathUtils.join(Services.dirsvc.get('ProfD', Ci.nsIFile).path, 'research-tags-state.json');
  }
  setting(name, fallback) {
    const v = Zotero.Prefs.get(this.pref + name, true); return v === undefined ? fallback : v;
  }
  setSetting(name, value) { Zotero.Prefs.set(this.pref + name, value, true); }
  groups() {
    const custom = this.setting('presets', '');
    try { return this.core.validatePresets(custom ? JSON.parse(custom) : this.defaults).groups; }
    catch (e) { Zotero.logError(e); return this.defaults.groups; }
  }
  async start() {
    if (Zotero.Prefs.get(this.pref + 'autoCCF', true) === undefined) this.setSetting('autoCCF', true);
    try { const state = await IOUtils.readJSON(this.statePath); this.records = state.records || {}; }
    catch (e) { if (e.name !== 'NotFoundError') Zotero.logError(e); }
    this.alive = true;
    this.observer = Zotero.Notifier.registerObserver({ notify: (event, type, ids) => {
      if (!this.alive || type !== 'item' || !['add', 'modify'].includes(event) || !this.setting('autoCCF', true)) return;
      for (const id of ids) if (!this.suppress.has(Number(id))) this.schedule(Number(id));
    } }, ['item'], 'research-tags');
    for (const w of Zotero.getMainWindows()) this.attach(w);
    await Zotero.PreferencePanes.register({
      pluginID: 'research-tags@natsuu.local', id: 'research-tags-preferences', label: '科研标签',
      src: this.rootURI + 'preferences.xhtml'
    });
  }
  async stop() {
    this.alive = false;
    Zotero.Notifier.unregisterObserver(this.observer);
    for (const { win, timer } of this.pending.values()) win.clearTimeout(timer);
    this.pending.clear();
    await this.tail.catch(() => {});
    for (const w of [...this.windows.keys()]) this.detach(w);
  }
  run(fn) {
    const promise = this.tail.then(() => {
      if (!this.alive) throw new Error('插件已停用');
      return fn();
    });
    this.tail = promise.catch(e => Zotero.logError(e)); return promise;
  }
  async persist() { await IOUtils.writeJSON(this.statePath, { schemaVersion: 1, records: this.records }, { tmpPath: this.statePath + '.tmp' }); }
  itemKey(item) { return item.libraryID + '/' + item.key; }
  metadata(item) {
    const f = name => { try { return item.getField(name) || ''; } catch (_) { return ''; } };
    return { itemType: Zotero.ItemTypes.getName(item.itemTypeID), publicationTitle: f('publicationTitle'),
      journalAbbreviation: f('journalAbbreviation'), proceedingsTitle: f('proceedingsTitle'), conferenceName: f('conferenceName') };
  }
  fingerprint(item) { return JSON.stringify(this.metadata(item)); }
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
    const timer = win.setTimeout(() => {
      this.pending.delete(id);
      this.run(async () => {
        if (!this.setting('autoCCF', true)) return;
        const item = await Zotero.Items.getAsync(id);
        if (!this.editable(item)) return;
        if (this.records[this.itemKey(item)]?.fingerprint === this.fingerprint(item)) return;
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
        for (const c of changes) { c.item.setTags(c.after); await c.item.save(); }
      });
    } catch (e) {
      // Restore in-memory state after transaction rollback.
      for (const c of changes) await c.item.reload();
      throw e;
    } finally { for (const c of changes) this.suppress.delete(c.item.id); }
    if (remember) {
      this.history.push({ label, changes: changes.map(c => ({ id: c.item.id, before: c.before, after: c.after, ccf: c.ccf })) });
      if (this.history.length > 30) this.history.shift();
    }
    return changes.length;
  }
  async editTags(ids, group, tag, action) {
    const { items, skipped } = await this.resolve(ids);
    const changes = items.map(item => ({ item, before: this.core.tagsSorted(item.getTags()), after: this.core.tagEdit(item.getTags(), group, tag, action) }))
      .filter(c => JSON.stringify(c.before) !== JSON.stringify(c.after));
    const n = await this.saveChanges(changes, action === 'add' ? '添加 ' + tag : '移除 ' + tag);
    return `已修改 ${n} 篇${skipped ? `；跳过 ${skipped} 个不可编辑或无父论文条目` : ''}`;
  }
  async undo() {
    const op = this.history.at(-1); if (!op) return '没有可撤销的操作';
    const changes = [], conflicts = [];
    for (const c of op.changes) {
      const item = await Zotero.Items.getAsync(c.id);
      if (!this.editable(item)) { conflicts.push(c.id); continue; }
      const patch = this.core.undoPatch(item.getTags(), c.before, c.after);
      if (!patch.ok) { conflicts.push(c.id); continue; }
      changes.push({ item, before: item.getTags(), after: patch.tags, ccf: c.ccf });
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
    const changes = [], records = []; const summary = { applied: 0, matched: 0, pending: 0, locked: 0 };
    for (const item of items) {
      if (!this.editable(item)) continue;
      const k = this.itemKey(item), prior = this.records[k], fingerprint = this.fingerprint(item);
      const result = this.catalog.match(this.metadata(item));
      const plan = this.core.ccfPlan(item.getTags(), result, prior, fingerprint);
      if (plan.status === 'locked') { summary.locked++; continue; }
      const rec = { fingerprint, status: plan.status, version: this.catalog.data.version, checkedAt: new Date().toISOString(),
        reason: plan.reason || result.reason || '', ownedTag: prior?.ownedTag || null, locked: false };
      if (plan.status === 'apply') {
        Object.assign(rec, { status: 'matched', entryID: result.entry.id, evidence: result.evidence, ownedTag: plan.ownedTag });
        summary.matched++;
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
      const after = this.core.tagsSorted([...before.filter(t => !this.core.ccfTag(t.tag) && !this.core.legacyCCF(t.tag)), { tag: 'CCF/' + entry.rank, type: 0 }]);
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ item, before, after, ccf: true });
    }
    await this.saveChanges(changes, '手动确认 CCF');
    for (const item of items) this.records[this.itemKey(item)] = { fingerprint: this.fingerprint(item), status: 'matched', locked: true,
      ownedTag: null, entryID: entry.id, version: this.catalog.data.version, checkedAt: new Date().toISOString(), evidence: ['用户手动确认'] };
    await this.persist(); return `已确认 ${items.length} 篇为 CCF/${entry.rank}，并锁定自动更新`;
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
    const button = doc.createXULElement('toolbarbutton');
    button.id = 'research-tags-button'; button.setAttribute('label', '科研标签');
    button.setAttribute('tooltiptext', '快速标签与 CCF · Ctrl/⌘+Shift+Y');
    button.setAttribute('style', 'min-width:72px; padding:4px 8px; margin-inline:4px;');
    button.addEventListener('command', () => this.open(win)); toolbar.insertBefore(button, doc.getElementById('zotero-tb-search'));
    const panel = doc.createXULElement('panel'); panel.id = 'research-tags-panel'; panel.setAttribute('noautohide', 'true');
    panel.setAttribute('type', 'arrow'); panel.setAttribute('orient', 'vertical');
    const host = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div'); host.className = 'rt-host'; panel.append(host);
    (doc.getElementById('mainPopupSet') || doc.documentElement).append(panel);
    const style = doc.createElementNS('http://www.w3.org/1999/xhtml', 'link'); style.setAttribute('rel', 'stylesheet'); style.setAttribute('href', this.rootURI + 'style.css'); doc.documentElement.append(style);
    const menu = doc.createXULElement('menuitem'); menu.setAttribute('label', '科研标签与 CCF…'); menu.addEventListener('command', () => this.open(win));
    doc.getElementById('zotero-itemmenu')?.append(menu);
    const key = e => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'y') { e.preventDefault(); this.open(win); } };
    win.addEventListener('keydown', key);
    this.windows.set(win, { button, panel, host, style, menu, key, ids: [], message: '', busy: false });
  }
  detach(win) {
    const state = this.windows.get(win); if (!state) return;
    state.panel.hidePopup(); for (const name of ['button', 'panel', 'style', 'menu']) state[name].remove();
    win.removeEventListener('keydown', state.key); this.windows.delete(win);
  }
  async open(win) {
    const s = this.windows.get(win); if (!s) return;
    const selection = win.ZoteroPane.getSelectedItems().map(i => i.id);
    const { items, skipped } = await this.resolve(selection);
    s.ids = items.map(i => i.id); s.message = skipped ? `跳过 ${skipped} 个不可编辑或无父论文条目` : '';
    await this.render(win); s.panel.openPopup(s.button, 'after_end', 0, 0, false, false);
  }
  refreshAll() { for (const [win, s] of this.windows) if (s.panel.state === 'open' && !s.busy) this.render(win).catch(e => Zotero.logError(e)); }
  async action(win, fn) {
    const s = this.windows.get(win); if (!s || s.busy) return;
    s.busy = true; await this.render(win);
    try { s.message = await this.run(fn); }
    catch (e) { s.message = '操作失败：' + e.message; }
    finally { s.busy = false; if (this.windows.has(win)) await this.render(win); }
  }
  async render(win) {
    const s = this.windows.get(win); if (!s) return;
    const { items } = await this.resolve(s.ids); if (!this.windows.has(win)) return;
    const doc = win.document, host = s.host; host.replaceChildren();
    const el = (name, text, parent = host) => { const node = doc.createElementNS('http://www.w3.org/1999/xhtml', name); if (text != null) node.textContent = text; parent.append(node); return node; };
    const btn = (label, parent, fn, disabled = false) => { const b = el('button', label, parent); b.type = 'button'; b.disabled = disabled || s.busy; b.addEventListener('click', fn); return b; };
    const head = el('div', null); head.className = 'rt-head'; el('strong', `科研标签 · 已选 ${items.length} 篇`, head);
    btn('关闭', head, () => s.panel.hidePopup());
    el('p', items.length === 1 ? items[0].getField('title') : '操作针对打开面板时选中的论文；切换选择后可重新打开。').className = 'rt-subtitle';
    const status = el('p', s.busy ? '正在保存…' : s.message || '点击添加或移除；阅读状态互斥。'); status.className = 'rt-message'; status.setAttribute('role', 'status');
    for (const group of this.groups()) {
      const section = el('section'); el('h3', group.label + (group.selection === 'single' ? ' · 单选' : ''), section);
      const row = el('div', null, section); row.className = 'rt-chips';
      for (const option of group.options) {
        const count = items.filter(i => i.hasTag(option.tag)).length;
        const all = items.length > 0 && count === items.length, partial = count > 0 && !all;
        const b = btn(option.label + (partial ? ` (${count}/${items.length})` : ''), row,
          () => this.action(win, () => this.editTags(s.ids, group, option.tag, all ? 'remove' : 'add')), !items.length);
        b.className = all ? 'rt-selected' : partial ? 'rt-partial' : '';
        b.setAttribute('aria-pressed', partial ? 'mixed' : String(all)); b.title = all ? '从所选论文全部移除' : '给所选论文全部添加';
        if (partial) { const remove = btn('−', row, () => this.action(win, () => this.editTags(s.ids, group, option.tag, 'remove'))); remove.title = '从所选论文全部移除 ' + option.label; }
      }
    }
    const extras = el('details'); el('summary', '扩展标签 · 场景与文献类型', extras);
    for (const g of this.defaults.extensionGroups || []) {
      const group = { ...g, selection: 'multiple', options: g.options.map(tag => ({ tag, label: tag.split('/').slice(1).join('/') })) };
      const row = el('div', null, extras); row.className = 'rt-chips';
      for (const o of group.options) {
        const all = items.length && items.every(i => i.hasTag(o.tag));
        const b = btn(o.label, row, () => this.action(win, () => this.editTags(s.ids, group, o.tag, all ? 'remove' : 'add')), !items.length); if (all) b.className = 'rt-selected';
      }
    }
    const ccf = el('section'); el('h3', 'CCF · 内置目录 2026-03', ccf);
    const controls = el('div', null, ccf); controls.className = 'rt-chips';
    btn('识别所选', controls, () => this.action(win, async () => {
      const { items } = await this.resolve(s.ids); const r = await this.classify(items);
      return `匹配 ${r.matched} 篇，新增/更新 ${r.applied} 篇，待确认 ${r.pending} 篇，锁定 ${r.locked} 篇`;
    }), !items.length);
    btn('锁定', controls, () => this.action(win, () => this.setLocked(s.ids, true)), !items.length);
    btn('解锁', controls, () => this.action(win, () => this.setLocked(s.ids, false)), !items.length);
    for (const item of items.slice(0, 6)) {
      const record = this.records[this.itemKey(item)], match = this.catalog.match(this.metadata(item));
      const entry = record?.entryID && this.catalog.data.entries.find(e => e.id === record.entryID);
      const tags = item.getTags().filter(t => this.core.ccfTag(t.tag) || this.core.legacyCCF(t.tag)).map(t => t.tag).join(', ');
      const line = el('div', null, ccf); line.className = 'rt-result';
      el('strong', item.getField('title'), line);
      el('div', `${tags || '尚无 CCF 标签'}${record?.locked ? ' · 已锁定' : ''}`, line);
      el('small', entry ? `${entry.name} · ${entry.rank} 类 · PDF 第 ${entry.page} 页 · ${record.version}` : record?.reason || (match.status === 'matched' ? `候选：${match.entry.name} · ${match.entry.rank} 类 · 第 ${match.entry.page} 页` : match.reason), line);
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
          if (Services.prompt.confirm(win, '确认 CCF 载体', `将 ${items.length} 篇论文标记为 ${entry.name}（CCF/${entry.rank}）。这会替换所选论文已有 CCF 等级标签，并锁定自动更新。`)) this.action(win, () => this.manualCCF(s.ids, entry));
        }, !items.length).title = entry.name;
      }
    });
    const prefs = el('details'); el('summary', '设置与标签选项', prefs);
    const label = el('label', null, prefs), checkbox = el('input', null, label); checkbox.type = 'checkbox'; checkbox.checked = this.setting('autoCCF', true);
    label.append(doc.createTextNode(' 新增或更新发表信息时自动匹配 CCF（离线）'));
    checkbox.addEventListener('change', () => this.setSetting('autoCCF', checkbox.checked));
    el('p', `来源：${this.catalog.data.sourceFile}。${this.catalog.data.entries.length} 条有效记录；未匹配不加等级。`, prefs);
    btn('编辑标签选项 JSON', prefs, () => {
      editor.hidden = !editor.hidden; if (!editor.hidden) textarea.value = JSON.stringify({ ...this.defaults, groups: this.groups() }, null, 2);
    });
    const editor = el('div', null, prefs); editor.hidden = true; const textarea = el('textarea', null, editor); textarea.rows = 12;
    btn('保存配置', editor, () => { try { const value = this.core.validatePresets(JSON.parse(textarea.value)); this.setSetting('presets', JSON.stringify(value)); s.message = '标签配置已保存'; this.render(win); } catch (e) { win.alert(e.message); } });
    btn('恢复默认选项', editor, () => { this.setSetting('presets', ''); s.message = '已恢复默认选项，现有论文标签不变'; this.render(win); });
    const foot = el('div'); foot.className = 'rt-foot';
    btn('撤销上一步', foot, () => this.action(win, () => this.undo()), !this.history.length);
    el('small', '本地匹配 · 不发送论文内容 · v0.1.0', foot);
  }
};

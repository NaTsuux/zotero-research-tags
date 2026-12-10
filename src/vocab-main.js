/* Vocabulary maintenance in the Zotero runtime: tag colors, renaming tags and collections, adding options. */
var ResearchTagsVocab = class {
  constructor(app) { this.app = app; this.core = app.core; }
  get lib() { return Zotero.Libraries.userLibraryID; }
  colored(presets) { return this.core.coloredTags(presets, this.app.tagPrefix()); }
  // Puts the vocabulary's colored tags at their vocabulary positions; other colored tags are left alone.
  async syncColors(previous = null) {
    const wanted = this.colored(this.app.presets());
    const dropped = previous ? this.colored(previous).map(w => w.name) : [];
    const ops = this.core.colorPlan(wanted, Zotero.SyncedSettings.get(this.lib, 'tagColors') || [], dropped);
    for (const op of ops) await Zotero.Tags.setColor(this.lib, op.name, op.color, op.position);
    return ops.length;
  }
  async usage(tag) {
    return Number(await Zotero.DB.valueQueryAsync(
      'SELECT COUNT(DISTINCT itemID) FROM itemTags JOIN tags USING(tagID) WHERE name IN (?, ?)', [tag, '#' + tag])) || 0;
  }
  topCollection(name) { return Zotero.Collections.getByLibrary(this.lib).find(c => !c.parentID && c.name === name); }
  // pairs: [{from, to}] tag renames from the editor; collPairs: the same for top-level collection names.
  async plan(next, pairs, collPairs = []) {
    const old = this.app.presets(), counts = {};
    for (const p of pairs) counts[p.from] = await this.usage(p.from);
    const tagRenames = this.core.renamePlan(pairs, from => counts[from]);
    const kept = new Set([...next.groups.flatMap(g => g.options.map(o => o.tag)), ...tagRenames.map(r => r.from)]);
    const removed = [];
    for (const g of old.groups) for (const o of g.options) if (!kept.has(o.tag)) {
      const count = await this.usage(o.tag); if (count) removed.push({ tag: o.tag, count });
    }
    const collRenames = this.core.renamePlan(collPairs);
    for (const r of collRenames) {
      if (this.topCollection(r.to) && !collRenames.some(x => x.from === r.to)) throw new Error('库里已有顶层集合「' + r.to + '」，不能改成同名');
      r.exists = !!this.topCollection(r.from);
    }
    const nextIds = new Set(next.domains.map(d => d.id));
    const removedDomains = old.domains.filter(d => !nextIds.has(d.id)).map(d => ({ label: d.label, collection: d.collection, count: this.topCollection(d.collection)?.getChildItems(true).length || 0 }));
    return { tagRenames, removed, collRenames, removedDomains };
  }
  describe(plan) {
    const lines = [];
    if (plan.tagRenames.length) lines.push('将改名的标签（含 # 与无 # 两种写法）：', ...plan.tagRenames.map(r => `  ${r.from} → ${r.to}（${r.count} 篇）`));
    if (plan.collRenames.length) lines.push('将改名的顶层集合：', ...plan.collRenames.map(r => `  ${r.from} → ${r.to}${r.exists ? '' : '（库中不存在，只改词表）'}`));
    if (plan.removed.length) lines.push('从词表删除、但库里仍在使用的标签（库里的标签不删除，库体检会列为词表外标签）：', ...plan.removed.map(r => `  ${r.tag}（${r.count} 篇）`));
    if (plan.removedDomains.length) lines.push('删除的领域（集合保留，其中论文会在体检中显示为不在任何领域；仅适用于这些领域的选项会变为适用所有领域）：', ...plan.removedDomains.map(d => `  ${d.label} / ${d.collection}（${d.count} 篇）`));
    return lines.join('\n');
  }
  // next === null restores the built-in vocabulary.
  async apply(next, plan = { tagRenames: [], collRenames: [] }) {
    const old = this.app.presets();
    for (const r of plan.collRenames) {
      const col = this.topCollection(r.from); if (!col) continue;
      col.name = r.to; await col.saveTx();
    }
    for (const r of plan.tagRenames) for (const deco of ['#', '']) {
      if (Zotero.Tags.getID(deco + r.from)) await Zotero.Tags.rename(this.lib, deco + r.from, deco + r.to);
    }
    this.app.setSetting('presets', next ? JSON.stringify(next) : '');
    await this.syncColors(old);
    this.app.refreshAll();
  }
  // Adds an option to a group from the archive panel; domains [] means all domains.
  async addOption(groupId, label, domains) {
    const next = JSON.parse(JSON.stringify(this.app.presets())), group = next.groups.find(g => g.id === groupId);
    const name = String(label || '').trim().replace(/^#\s*/, '');
    if (!group || !name) throw new Error('名称为空');
    const option = { label: name, tag: group.prefix + name };
    if (domains.length) option.domains = domains;
    group.options.push(option);
    this.core.validatePresets(next);
    this.app.setSetting('presets', JSON.stringify(next));
    return `已在「${group.label}」新增「${name}」`;
  }
};

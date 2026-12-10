/* Preference pane logic. Loaded before the pane markup is inserted, so it waits for the container. */
(function () {
  'use strict';
  let initialized = false;

  function el(name, className, parent, text) {
    const node = document.createElementNS('http://www.w3.org/1999/xhtml', name);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    if (parent) parent.append(node);
    return node;
  }

  // The editor works on an in-memory model. `was` fields remember the stored names so saving can rename tags and collections.
  const uid = prefix => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  function toModel(presets) {
    return {
      inbox: presets.inbox, wasInbox: presets.inbox,
      domains: presets.domains.map(d => ({ ...d, was: d.collection })),
      groups: presets.groups.map(g => ({ ...g, options: g.options.map(o => ({ ...o, domains: o.domains && [...o.domains], was: o.tag })) }))
    };
  }
  function toPresets(model) {
    return {
      schemaVersion: 2, inbox: model.inbox.trim(),
      domains: model.domains.map(d => ({ id: d.id, label: d.label.trim(), collection: d.collection.trim() })),
      groups: model.groups.map(g => ({
        id: g.id, label: g.label.trim(), selection: g.selection, prefix: g.prefix,
        options: g.options.filter(o => o.label.trim() || o.tag.trim()).map(o => {
          const r = { label: o.label.trim(), tag: o.tag.trim() };
          if (o.color) r.color = o.color.toUpperCase();
          if (o.domains && o.domains.length) r.domains = [...o.domains];
          return r;
        })
      }))
    };
  }
  function renames(model) {
    const tags = model.groups.flatMap(g => g.options).filter(o => o.was && o.tag.trim() && o.was !== o.tag.trim()).map(o => ({ from: o.was, to: o.tag.trim() }));
    const colls = [...model.domains.map(d => ({ from: d.was, to: d.collection.trim() })), { from: model.wasInbox, to: model.inbox.trim() }].filter(p => p.from && p.to && p.from !== p.to);
    return { tags, colls };
  }

  function iconButton(parent, text, action, title) {
    const b = el('button', null, parent, text); b.type = 'button'; b.dataset.action = action; if (title) b.title = title; return b;
  }
  function input(parent, field, value, placeholder, cls) {
    const i = el('input', cls, parent); i.type = 'text'; i.value = value || ''; i.placeholder = placeholder || ''; i.dataset.field = field; return i;
  }

  function optionRow(list, model, gi, oi) {
    const option = model.groups[gi].options[oi];
    const row = el('div', 'rt-row rt-option', list); row.dataset.oi = oi;
    input(row, 'label', option.label, '显示名称');
    input(row, 'tag', option.tag, '标签（含前缀）');
    const colorBox = el('label', 'rt-small', row); const on = el('input', null, colorBox); on.type = 'checkbox'; on.checked = !!option.color; on.dataset.field = 'colorOn';
    colorBox.append(document.createTextNode('彩色 '));
    const color = el('input', null, colorBox); color.type = 'color'; color.value = option.color || '#5FB236'; color.dataset.field = 'color';
    const doms = el('span', 'rt-domains', row); doms.title = '适用领域；全不勾为所有领域';
    for (const d of model.domains) {
      const lab = el('label', 'rt-small', doms); const box = el('input', null, lab); box.type = 'checkbox'; box.dataset.domain = d.id;
      box.checked = !!option.domains?.includes(d.id); lab.append(document.createTextNode(' ' + (d.label || d.id)));
    }
    iconButton(row, '↑', 'up-option', '上移'); iconButton(row, '↓', 'down-option', '下移'); iconButton(row, '删除', 'delete-option');
  }

  function groupBlock(root, model, gi) {
    const group = model.groups[gi];
    const box = el('div', 'rt-group', root); box.dataset.gi = gi;
    const head = el('div', 'rt-group-head', box);
    input(head, 'glabel', group.label, '类别名称');
    input(head, 'prefix', group.prefix, '标签前缀，如 方法/', 'rt-prefix');
    const sel = el('select', null, head); sel.dataset.field = 'selection';
    for (const [v, t] of [['multiple', '多选'], ['single', '单选']]) { const o = el('option', null, sel, t); o.value = v; o.selected = group.selection === v; }
    iconButton(head, '↑', 'up-group', '上移类别'); iconButton(head, '↓', 'down-group', '下移类别'); iconButton(head, '删除类别', 'delete-group');
    const list = el('div', null, box);
    group.options.forEach((_, oi) => optionRow(list, model, gi, oi));
    iconButton(box, '添加选项', 'add-option');
  }

  function domainBlock(root, model) {
    const box = el('div', 'rt-group', root);
    const head = el('div', 'rt-group-head', box);
    el('strong', null, head, '领域与集合');
    el('small', null, head, '改集合名会同时重命名库里同名的顶层集合；删除领域不删除集合');
    const inbox = el('div', 'rt-row', box); el('span', null, inbox, '收件箱集合');
    input(inbox, 'inbox', model.inbox, '收件箱集合名');
    model.domains.forEach((d, di) => {
      const row = el('div', 'rt-row', box); row.dataset.di = di;
      el('span', null, row, d.id);
      input(row, 'label', d.label, '显示名称'); input(row, 'collection', d.collection, '顶层集合名');
      iconButton(row, '↑', 'up-domain', '上移'); iconButton(row, '↓', 'down-domain', '下移'); iconButton(row, '删除', 'delete-domain');
    });
    iconButton(box, '添加领域', 'add-domain');
  }

  function render(root, model) {
    root.replaceChildren();
    domainBlock(root, model);
    model.groups.forEach((_, gi) => groupBlock(root, model, gi));
    iconButton(root, '添加类别', 'add-group');
  }

  function sync(root, model) {
    const val = (node, field) => node.querySelector(`[data-field=${field}]`).value;
    model.inbox = val(root, 'inbox');
    for (const row of root.querySelectorAll('[data-di]')) {
      const d = model.domains[+row.dataset.di]; d.label = val(row, 'label'); d.collection = val(row, 'collection');
    }
    for (const box of root.querySelectorAll('[data-gi]')) {
      const g = model.groups[+box.dataset.gi];
      g.label = val(box, 'glabel'); g.selection = val(box, 'selection');
      const prefix = val(box, 'prefix');
      for (const row of box.querySelectorAll('[data-oi]')) {
        const o = g.options[+row.dataset.oi];
        o.label = val(row, 'label'); o.tag = val(row, 'tag');
        o.color = row.querySelector('[data-field=colorOn]').checked ? val(row, 'color') : undefined;
        const ids = [...row.querySelectorAll('input[data-domain]')].filter(b => b.checked).map(b => b.dataset.domain);
        o.domains = ids.length ? ids : undefined;
      }
      // A new prefix carries the tags that used the old one; an option with a name but no tag gets prefix + name.
      for (const o of g.options) {
        if (prefix !== g.prefix && g.prefix && o.tag.startsWith(g.prefix)) o.tag = prefix + o.tag.slice(g.prefix.length);
        if (o.label.trim() && (!o.tag.trim() || o.tag === prefix)) o.tag = prefix + o.label.trim();
      }
      g.prefix = prefix;
    }
  }

  function move(list, i, d) { const j = i + d; if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]]; }

  // Handles one structural button; returns false when the click was not a structure edit.
  function edit(model, button) {
    const action = button.dataset.action;
    const gi = +button.closest('[data-gi]')?.dataset.gi, oi = +button.closest('[data-oi]')?.dataset.oi, di = +button.closest('[data-di]')?.dataset.di;
    const g = model.groups[gi];
    switch (action) {
      case 'up-option': move(g.options, oi, -1); break;
      case 'down-option': move(g.options, oi, 1); break;
      case 'delete-option': g.options.splice(oi, 1); break;
      case 'add-option': g.options.push({ label: '', tag: g.prefix }); break;
      case 'up-group': move(model.groups, gi, -1); break;
      case 'down-group': move(model.groups, gi, 1); break;
      case 'delete-group': model.groups.splice(gi, 1); break;
      case 'add-group': model.groups.push({ id: uid('g'), label: '新类别', selection: 'multiple', prefix: '新类别/', options: [] }); break;
      case 'up-domain': move(model.domains, di, -1); break;
      case 'down-domain': move(model.domains, di, 1); break;
      case 'add-domain': model.domains.push({ id: uid('d'), label: '新领域', collection: '' }); break;
      case 'delete-domain': {
        const [gone] = model.domains.splice(di, 1);
        for (const o of model.groups.flatMap(x => x.options)) {
          if (!o.domains) continue;
          o.domains = o.domains.filter(id => id !== gone.id); if (!o.domains.length) o.domains = undefined;
        }
        break;
      }
      default: return false;
    }
    return true;
  }

  function bindSources() {
    const root = document.getElementById('research-tags-sources');
    if (!root || root.dataset.bound) return;
    root.dataset.bound = '1';
    const pref = 'extensions.research-tags.metadata.sources';
    const options = [['crossref', 'Crossref'], ['openalex', 'OpenAlex'], ['semanticscholar', 'Semantic Scholar'], ['openreview', 'OpenReview']];
    const current = new Set(String(Zotero.Prefs.get(pref, true) || '').split(',').map(s => s.trim()).filter(Boolean));
    for (const [id, label] of options) {
      const line = el('label', 'rt-pref-line', root);
      const box = el('input', null, line); box.type = 'checkbox'; box.checked = current.has(id); box.dataset.source = id;
      line.append(document.createTextNode(' ' + label));
    }
    root.addEventListener('change', () => {
      const value = [...root.querySelectorAll('input[data-source]')].filter(box => box.checked).map(box => box.dataset.source).join(',');
      Zotero.Prefs.set(pref, value, true);
    });
  }

  function bindText(id, name) {
    const input = document.getElementById(id);
    if (!input || input.dataset.bound) return;
    input.dataset.bound = '1';
    const pref = 'extensions.research-tags.metadata.' + name;
    const value = Zotero.Prefs.get(pref, true);
    if (value != null) input.value = value;
    input.addEventListener('change', () => Zotero.Prefs.set(pref, input.value.trim(), true));
  }

  function bindSimilarity() {
    const input = document.getElementById('research-tags-similarity');
    if (!input || input.dataset.bound) return;
    input.dataset.bound = '1';
    const pref = 'extensions.research-tags.metadata.similarity';
    const value = Number(Zotero.Prefs.get(pref, true));
    input.value = isFinite(value) ? value : 0.7;
    input.addEventListener('change', () => {
      let v = Number(input.value); if (!isFinite(v)) v = 0.7;
      v = Math.min(1, Math.max(0, v)); input.value = v;
      Zotero.Prefs.set(pref, String(v), true);
    });
  }

  function init(app, root) {
    const status = document.getElementById('research-tags-status');
    const message = text => { if (status) status.textContent = text; };
    let model = toModel(app.presets());
    render(root, model);
    bindSources();
    bindText('research-tags-email', 'email');
    bindText('research-tags-s2-key', 'semanticScholarKey');
    bindText('research-tags-openalex-key', 'openAlexKey');
    bindSimilarity();
    root.addEventListener('click', event => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      sync(root, model);
      if (edit(model, button)) render(root, model);
    });
    root.addEventListener('change', event => {
      if (event.target.dataset?.field === 'prefix') { sync(root, model); render(root, model); }
    });
    document.getElementById('research-tags-save')?.addEventListener('click', async () => {
      try {
        sync(root, model);
        const value = app.core.validatePresets(toPresets(model));
        const r = renames(model);
        const plan = await app.vocab.plan(value, r.tags, r.colls);
        const text = app.vocab.describe(plan);
        if (text && !Services.prompt.confirm(window, '保存词表', text + '\n\n确认保存？')) { message('已取消保存。'); return; }
        await app.vocab.apply(value, plan);
        model = toModel(app.presets()); render(root, model);
        message('已保存' + (plan.tagRenames.length ? `；改名 ${plan.tagRenames.length} 个标签` : '') + '；已打开的归档面板会自动刷新。');
      } catch (e) { message('保存失败：' + e.message); }
    });
    document.getElementById('research-tags-reset')?.addEventListener('click', async () => {
      try {
        if (!Services.prompt.confirm(window, '恢复默认词表', '自定义的类别、选项、领域与颜色会被默认词表替换；库里的标签与集合不变。')) return;
        await app.vocab.apply(null);
        model = toModel(app.presets()); render(root, model);
        message('已恢复默认词表；现有论文标签不变。');
      } catch (e) { message('恢复失败：' + e.message); }
    });
  }

  function start() {
    if (initialized) return;
    const root = document.getElementById('research-tags-groups');
    const app = Zotero.ResearchTags;
    if (!root || !app) return;
    initialized = true;
    observer.disconnect();
    try { init(app, root); }
    catch (e) { Zotero.logError(e); root.textContent = '设置页初始化失败：' + e.message; }
  }

  const observer = new MutationObserver(start);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('load', start, true);
  start();
})();

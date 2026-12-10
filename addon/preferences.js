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

  function optionRow(list, option) {
    const row = el('div', 'rt-row', list);
    row.dataset.option = '1';
    const label = el('input', null, row); label.type = 'text'; label.placeholder = '显示名称'; label.value = option?.label || ''; label.dataset.field = 'label';
    const tag = el('input', null, row); tag.type = 'text'; tag.placeholder = '标签（含前缀）'; tag.value = option?.tag || ''; tag.dataset.field = 'tag';
    const domains = el('input', null, row); domains.type = 'text'; domains.placeholder = '限定领域 id，逗号分隔，留空为全部'; domains.value = (option?.domains || []).join(','); domains.dataset.field = 'domains';
    const del = el('button', null, row, '删除'); del.type = 'button'; del.dataset.action = 'delete';
    return row;
  }

  function groupBlock(root, group) {
    const box = el('div', 'rt-group', root);
    box.dataset.group = group.id; box.dataset.label = group.label; box.dataset.selection = group.selection; box.dataset.prefix = group.prefix;
    const head = el('div', 'rt-group-head', box);
    el('strong', null, head, group.label);
    el('small', null, head, (group.selection === 'single' ? '单选' : '多选') + (group.prefix ? ' · 标签前缀 ' + group.prefix : ' · 无前缀'));
    const list = el('div', null, box); list.dataset.list = '1';
    for (const option of group.options) optionRow(list, option);
    const add = el('button', null, box, '添加选项'); add.type = 'button'; add.dataset.action = 'add-option';
  }

  function domainBlock(root, presets) {
    const box = el('div', 'rt-group', root);
    box.dataset.domains = '1';
    const head = el('div', 'rt-group-head', box);
    el('strong', null, head, '领域与集合');
    el('small', null, head, '领域 id 固定；可改显示名称与顶层集合名');
    const inbox = el('div', 'rt-row', box); el('span', null, inbox, '收件箱集合');
    const input = el('input', null, inbox); input.type = 'text'; input.value = presets.inbox; input.dataset.field = 'inbox';
    for (const d of presets.domains) {
      const row = el('div', 'rt-row', box); row.dataset.domain = d.id;
      el('span', null, row, d.id);
      const label = el('input', null, row); label.type = 'text'; label.value = d.label; label.placeholder = '显示名称'; label.dataset.field = 'label';
      const coll = el('input', null, row); coll.type = 'text'; coll.value = d.collection; coll.placeholder = '顶层集合名'; coll.dataset.field = 'collection';
    }
  }

  function build(app, root) {
    root.replaceChildren();
    const presets = app.presets();
    domainBlock(root, presets);
    for (const group of presets.groups) groupBlock(root, group);
  }

  function collect(app, root) {
    const domains = [...root.querySelectorAll('[data-domain]')].map(row => ({
      id: row.dataset.domain, label: row.querySelector('[data-field=label]').value.trim(), collection: row.querySelector('[data-field=collection]').value.trim()
    }));
    const groups = [...root.querySelectorAll('[data-group]')].map(box => ({
      id: box.dataset.group, label: box.dataset.label, selection: box.dataset.selection, prefix: box.dataset.prefix,
      options: [...box.querySelectorAll('[data-option]')].map(row => {
        const o = { label: row.querySelector('[data-field=label]').value.trim(), tag: row.querySelector('[data-field=tag]').value.trim() };
        const ids = row.querySelector('[data-field=domains]').value.split(',').map(x => x.trim()).filter(Boolean);
        if (ids.length) o.domains = ids;
        return o;
      }).filter(o => o.label || o.tag)
    }));
    return { schemaVersion: 2, inbox: root.querySelector('[data-field=inbox]').value.trim(), domains, groups };
  }

  function bindSources() {
    const root = document.getElementById('research-tags-sources');
    if (!root || root.dataset.bound) return;
    root.dataset.bound = '1';
    const pref = 'extensions.research-tags.metadata.sources';
    const options = [['dblp', 'DBLP（计算机领域正式发表版本）'], ['crossref', 'Crossref'], ['openalex', 'OpenAlex'], ['semanticscholar', 'Semantic Scholar'], ['openreview', 'OpenReview']];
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

  function bindEmail() {
    const input = document.getElementById('research-tags-email');
    if (!input || input.dataset.bound) return;
    input.dataset.bound = '1';
    const pref = 'extensions.research-tags.metadata.email';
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
    build(app, root);
    bindSources();
    bindEmail();
    bindSimilarity();
    root.addEventListener('click', event => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      if (action === 'delete') { button.closest('[data-option]')?.remove(); return; }
      const box = button.closest('[data-group]');
      if (!box) return;
      const list = box.querySelector('[data-list]');
      if (!list) return;
      if (action === 'add-option') optionRow(list, { label: '', tag: box.dataset.prefix });
    });
    document.getElementById('research-tags-save')?.addEventListener('click', () => {
      try {
        const value = app.core.validatePresets(collect(app, root));
        app.setSetting('presets', JSON.stringify(value));
        app.refreshAll();
        build(app, root);
        message('已保存；已打开的归档面板会自动刷新。');
      } catch (e) { message('保存失败：' + e.message); }
    });
    document.getElementById('research-tags-reset')?.addEventListener('click', () => {
      app.setSetting('presets', '');
      build(app, root);
      app.refreshAll();
      message('已恢复默认选项；现有论文标签不变。');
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

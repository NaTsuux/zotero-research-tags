/* Pure logic shared by Zotero and Node tests. No network or Zotero dependency. */
(function (root) {
  'use strict';
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function normalize(value) {
    return String(value || '').normalize('NFKC').toLowerCase()
      .replace(/&/g, ' and ').replace(/[’'`]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
  }
  function venueKey(value) {
    return normalize(value)
      .replace(/\b(?:19|20)\d{2}\b/g, ' ')
      .replace(/\b\d+(?:st|nd|rd|th)\b/g, ' ')
      .replace(/^proceedings(?: of)?(?: the)?\s+/, '')
      .replace(/^the\s+/, '').trim().replace(/\s+/g, ' ');
  }
  function tagsSorted(tags) {
    return tags.map(t => ({ tag: t.tag, type: t.type || 0 })).sort((a, b) => a.tag.localeCompare(b.tag));
  }
  function tagEdit(tags, group, tag, action) {
    if (!group.options.some(o => o.tag === tag)) throw new Error('标签不在当前配置中');
    let result = tagsSorted(tags);
    if (action === 'remove') return result.filter(t => t.tag !== tag);
    if (action !== 'add') throw new Error('未知标签操作');
    if (group.selection === 'single') result = result.filter(t => !t.tag.startsWith(group.prefix));
    if (!result.some(t => t.tag === tag)) result.push({ tag, type: 0 });
    return tagsSorted(result);
  }
  function undoPatch(current, before, after) {
    const b = new Map(tagsSorted(before).map(t => [t.tag, t]));
    const a = new Map(tagsSorted(after).map(t => [t.tag, t]));
    const c = new Map(tagsSorted(current).map(t => [t.tag, t]));
    const keys = [...new Set([...b.keys(), ...a.keys()])].filter(k => !same(b.get(k), a.get(k)));
    const conflicts = keys.filter(k => !same(a.get(k), c.get(k)));
    // A new reading status also conflicts with undoing an old exclusive choice.
    if (keys.some(k => k.startsWith('状态/')) && !same(
      tagsSorted(current).filter(t => t.tag.startsWith('状态/')),
      tagsSorted(after).filter(t => t.tag.startsWith('状态/')))) conflicts.push('状态/');
    if (conflicts.length) return { ok: false, conflicts };
    for (const k of keys) { if (b.has(k)) c.set(k, b.get(k)); else c.delete(k); }
    return { ok: true, tags: tagsSorted([...c.values()]) };
  }
  function validatePresets(value) {
    if (!value || !Array.isArray(value.groups) || value.groups.length !== 5) throw new Error('需要保留五个标签类别');
    const ids = new Set(), tags = new Set();
    const required = { status: '状态/', method: '方法/', challenge: '挑战/', data: '数据/', priority: '优先级/' };
    for (const g of value.groups) {
      if (!required[g.id] || ids.has(g.id) || g.prefix !== required[g.id]) throw new Error('类别 ID 或标签前缀错误');
      ids.add(g.id);
      if (g.selection !== (g.id === 'status' ? 'single' : 'multiple')) throw new Error('阅读状态必须单选，其他类别必须多选');
      if (!g.label || !Array.isArray(g.options) || !g.options.length || g.options.length > 100) throw new Error('类别需要 1–100 个选项');
      for (const o of g.options) {
        if (typeof o.tag !== 'string' || !o.tag.startsWith(g.prefix) || o.tag.length <= g.prefix.length || !o.label || tags.has(o.tag)) throw new Error('选项名称、前缀或唯一性不符合要求');
        tags.add(o.tag);
      }
    }
    return value;
  }
  const ccfTag = t => /^CCF\/[ABC]$/.test(t);
  const legacyCCF = t => /^#\s*CCF[ABCD]$/i.test(t);
  class Catalog {
    constructor(data, aliases = {}) {
      this.data = data; this.index = new Map();
      for (const e of data.entries) {
        for (const name of [e.name, e.acronym, ...(e.aliases || []), ...(aliases[e.id] || [])]) {
          const k = venueKey(name); if (!k) continue;
          if (!this.index.has(k)) this.index.set(k, new Map());
          this.index.get(k).set(e.id, e);
        }
      }
    }
    match(meta) {
      const kind = meta.itemType === 'journalArticle' ? 'journal' : meta.itemType === 'conferencePaper' ? 'conference' : null;
      if (!kind) return { status: 'unmatched', reason: '条目尚未标为期刊或会议论文，请核对正式发表信息' };
      const fields = kind === 'journal'
        ? [meta.publicationTitle, meta.journalAbbreviation]
        : [meta.proceedingsTitle, meta.conferenceName];
      const values = fields.filter(v => v && v.trim());
      if (!values.length) return { status: 'unmatched', reason: '缺少期刊名或会议名' };
      if (values.some(v => /arxiv|biorxiv|preprint/i.test(v))) return { status: 'unmatched', reason: '仅有预印本载体信息' };
      const candidates = new Map(); let evidence = [];
      const risky = /\b(workshops?|companion|posters?|demos?|demonstrations?|adjunct|extended abstracts|doctoral|symposium abstracts)\b/i;
      // Conflicting or abbreviated side-event metadata must never inherit the main conference rank.
      if (values.some(v => risky.test(v))) {
        for (const v of values) {
          const found = [...(this.index.get(venueKey(v))?.values() || [])].filter(e => e.kind === kind && risky.test(e.name));
          for (const e of found) candidates.set(e.id, e);
        }
        if (!candidates.size) return { status: 'unmatched', reason: '检测到 Workshop / Companion / 附属活动，不能继承主会等级' };
      } else {
        for (const value of values) {
          // Remove a trailing acronym only when its contents independently identify the SAME entry.
          const paren = value.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
          const direct = [...(this.index.get(venueKey(value))?.values() || [])].filter(e => e.kind === kind);
          if (paren) {
            const left = [...(this.index.get(venueKey(paren[1]))?.values() || [])].filter(e => e.kind === kind);
            const right = new Set([...(this.index.get(venueKey(paren[2]))?.keys() || [])]);
            for (const e of left) if (right.has(e.id)) direct.push(e);
          }
          for (const e of direct) { candidates.set(e.id, e); evidence.push(value); }
        }
      }
      if (candidates.size === 1) return { status: 'matched', entry: [...candidates.values()][0], evidence: [...new Set(evidence)], version: this.data.version };
      if (candidates.size > 1) return { status: 'ambiguous', reason: '载体字段指向多个目录条目，请确认', candidates: [...candidates.values()] };
      return { status: 'unmatched', reason: '内置目录未精确匹配；可手动搜索目录确认' };
    }
    search(query) {
      const q = normalize(query); if (!q) return [];
      return this.data.entries.filter(e => normalize([e.name, e.acronym, ...(e.aliases || [])].join(' ')).includes(q)).slice(0, 25);
    }
  }
  function ccfPlan(tags, result, record, fingerprint) {
    if (record?.locked) return { status: 'locked' };
    const existing = tags.filter(t => ccfTag(t.tag) || legacyCCF(t.tag));
    // Only replace a tag that this plugin previously created and still owns.
    const owned = record?.ownedTag && existing.length === 1 && existing[0].tag === record.ownedTag;
    if (existing.length && !owned) return { status: 'manual', reason: '已有人工或旧版 CCF 标签，保留并等待确认' };
    if (result.status !== 'matched') {
      if (owned && (record.fingerprint !== fingerprint || record.status === 'stale')) return { status: 'stale', reason: '载体信息变化，旧等级需人工核对' };
      return result;
    }
    const target = 'CCF/' + result.entry.rank;
    const updated = tags.filter(t => !owned || t.tag !== record.ownedTag);
    if (!updated.some(t => t.tag === target)) updated.push({ tag: target, type: 0 });
    return { status: 'apply', tags: tagsSorted(updated), ownedTag: target };
  }
  const api = { normalize, venueKey, tagsSorted, tagEdit, undoPatch, validatePresets, Catalog, ccfPlan, ccfTag, legacyCCF };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ResearchTagsCore = api;
})(this);

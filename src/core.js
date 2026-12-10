/* Pure logic shared by Zotero and Node tests. No network or Zotero dependency. */
(function (root) {
  'use strict';
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function normalize(value) {
    return String(value || '').normalize('NFKC').toLowerCase()
      .replace(/&/g, ' and ').replace(/[’'`]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
  }
  const ORDINAL_WORDS = /\b(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety) )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth|fortieth|fiftieth)\b/g;
  // OpenReview labels main-track papers "ICML 2023 Poster" or "NeurIPS 2023 oral"; that is a presentation format.
  const PRESENTATION = /\b((?:19|20)\d{2})\s+(?:oral|spotlight|poster)\b/gi;
  // Edition boilerplate (years, numeric and spelled ordinals, "Proceedings of the", volume and presentation suffixes)
  // is dropped from both catalog names and item venues, so only the venue's own words are compared.
  function venueKey(value) {
    return normalize(value)
      .replace(PRESENTATION, '$1')
      .replace(/\bieee computer society\b/g, 'ieee')
      .replace(/\b(?:19|20)\d{2}\b/g, ' ')
      .replace(/\b\d+(?:st|nd|rd|th)\b/g, ' ')
      .replace(ORDINAL_WORDS, ' ')
      .replace(/\s+/g, ' ').trim()
      .replace(/ (?:v|vol|volume|part) ?(?:\d+|[ivx]+)$/, '')
      // A trailing 1-2 digit number is an edition/year suffix ("USENIX Security 22"), not part of the name.
      .replace(/ \d{1,2}$/, '')
      .replace(/^proceedings(?: of)?(?: the)?(?: on)?\s+/, '')
      .replace(/^the\s+/, '').trim();
  }
  // Order-free venue words without publisher prefixes: "IEEE/CVF Conference on Computer Vision and Pattern
  // Recognition" and the catalog's "IEEE/CVF Computer Vision and Pattern Recognition Conference" agree.
  const VENUE_FILLER = new Set(['of', 'the', 'on', 'and', 'for', 'in', 'at', 'ieee', 'acm', 'cvf', 'usenix', 'proceedings', 'annual']);
  const venueWords = value => [...new Set(venueKey(value).split(' ').filter(w => w && !VENUE_FILLER.has(w)))].sort();
  const venueBag = value => venueWords(value).join(' ');
  const VENUE_TYPE = new Set(['conference', 'conferences', 'symposium', 'international', 'workshop', 'workshops', 'meeting', 'journal', 'transactions']);
  function tagsSorted(tags) {
    return tags.map(t => ({ tag: t.tag, type: t.type || 0 })).sort((a, b) => a.tag.localeCompare(b.tag));
  }
  // Managed tags may carry an Ethereal Style "#" decoration. Both forms are the same logical tag.
  const stripDecor = tag => String(tag == null ? '' : tag).replace(/^#\s*/, '');
  const decorate = (tag, prefix) => (prefix || '') + tag;
  // A group without a prefix owns exactly its listed tags; otherwise everything under the prefix.
  const inGroup = (group, logical) => group.prefix ? logical.startsWith(group.prefix) : group.options.some(o => o.tag === logical);
  function tagEdit(tags, group, tag, action, prefix = '') {
    if (!group.options.some(o => o.tag === tag)) throw new Error('标签不在当前配置中');
    const target = decorate(tag, prefix);
    const result = tagsSorted(tags);
    if (action === 'remove') return result.filter(t => stripDecor(t.tag) !== tag);
    if (action !== 'add') throw new Error('未知标签操作');
    const kept = result.filter(t => {
      const logical = stripDecor(t.tag);
      if (group.selection === 'single' && inGroup(group, logical)) return false;
      // Drop other decorations of the same logical tag so writes migrate in place.
      return logical !== tag || t.tag === target;
    });
    if (!kept.some(t => t.tag === target)) kept.push({ tag: target, type: 0 });
    return tagsSorted(kept);
  }
  function undoPatch(current, before, after) {
    const key = t => stripDecor(t.tag);
    const sig = t => t ? key(t) + ':' + (t.type || 0) : null;
    const toMap = list => { const m = new Map(); for (const t of tagsSorted(list)) m.set(key(t), t); return m; };
    const b = toMap(before), a = toMap(after), c = toMap(current);
    const keys = [...new Set([...b.keys(), ...a.keys()])].filter(k => sig(b.get(k)) !== sig(a.get(k)));
    const conflicts = keys.filter(k => sig(a.get(k)) !== sig(c.get(k)));
    const logicalStatus = list => tagsSorted(list).filter(t => key(t).startsWith('状态/')).map(t => ({ tag: key(t), type: t.type || 0 }));
    // A new reading status also conflicts with undoing an old exclusive choice.
    if (keys.some(k => k.startsWith('状态/')) && !same(logicalStatus(current), logicalStatus(after))) conflicts.push('状态/');
    if (conflicts.length) return { ok: false, conflicts };
    for (const k of keys) { if (b.has(k)) c.set(k, b.get(k)); else c.delete(k); }
    return { ok: true, tags: tagsSorted([...c.values()]) };
  }
  const COLOR_RE = /^#[0-9a-fA-F]{6}$/, MAX_COLORS = 9;
  function validatePresets(value) {
    if (!value || value.schemaVersion !== 2) throw new Error('词表需要 schemaVersion 2');
    if (typeof value.inbox !== 'string' || !value.inbox.trim()) throw new Error('需要收件箱集合名');
    if (!Array.isArray(value.domains) || !value.domains.length || value.domains.length > 20) throw new Error('需要 1–20 个领域');
    const domainIds = new Set(), names = new Set([value.inbox]);
    for (const d of value.domains) {
      if (!d || !d.id || !d.label || !d.collection || domainIds.has(d.id) || names.has(d.collection)) throw new Error('领域需要唯一的 id、名称与集合名');
      domainIds.add(d.id); names.add(d.collection);
    }
    if (!Array.isArray(value.groups) || value.groups.length > 30) throw new Error('标签类别最多 30 个');
    const ids = new Set(), prefixes = new Set(), tags = new Set(); let colored = 0;
    for (const g of value.groups) {
      if (!g || !g.id || ids.has(g.id) || typeof g.prefix !== 'string' || prefixes.has(g.prefix) || g.prefix === '等级/') throw new Error('类别需要唯一的 ID 与标签前缀（“等级/”留给 CCF）');
      ids.add(g.id); prefixes.add(g.prefix);
      if (g.selection !== 'single' && g.selection !== 'multiple') throw new Error('类别需要指定单选或多选');
      if (!g.label || !Array.isArray(g.options) || g.options.length > 200) throw new Error('类别需要名称，选项不超过 200 个');
      for (const o of g.options) {
        if (typeof o.tag !== 'string' || !o.tag.startsWith(g.prefix) || o.tag.length <= g.prefix.length || !o.label || tags.has(o.tag) || stripDecor(o.tag) !== o.tag) throw new Error('选项名称、前缀或唯一性不符合要求：' + (o.tag || o.label));
        if (o.domains !== undefined && (!Array.isArray(o.domains) || o.domains.some(id => !domainIds.has(id)))) throw new Error('选项的 domains 必须是已有领域 id');
        if (o.color !== undefined) { if (!COLOR_RE.test(o.color)) throw new Error('颜色需为 #RRGGBB：' + o.tag); colored++; }
        tags.add(o.tag);
      }
    }
    if (colored > MAX_COLORS) throw new Error('彩色标签最多 ' + MAX_COLORS + ' 个（Zotero 只有 9 个数字键）');
    return value;
  }
  // Tags of the vocabulary that carry a color, in vocabulary order, with their decorated names.
  const coloredTags = (presets, prefix = '') => presets.groups.flatMap(g => g.options.filter(o => o.color).map(o => ({ name: decorate(o.tag, prefix), color: o.color })));
  // existing: Zotero's ordered tagColors list. Simulates Zotero.Tags.setColor so each op is valid when applied in sequence.
  // Only wanted names are placed (position = index in wanted); `dropped` names lose their color; other colored tags are untouched.
  function colorPlan(wanted, existing, dropped = []) {
    const list = existing.map(e => ({ name: e.name, color: e.color })), ops = [];
    for (const name of dropped) {
      const at = list.findIndex(e => e.name === name);
      if (at >= 0 && !wanted.some(w => w.name === name)) { list.splice(at, 1); ops.push({ name, color: false }); }
    }
    wanted.forEach((w, position) => {
      const at = list.findIndex(e => e.name === w.name);
      if (at === position && list[at].color.toLowerCase() === w.color.toLowerCase()) return;
      if (at >= 0) list.splice(at, 1);
      list.splice(position, 0, { name: w.name, color: w.color });
      ops.push({ name: w.name, color: w.color, position });
    });
    return ops;
  }
  // pairs: [{from, to}] from the editor; count(from) gives how many papers are affected. Rejects chains and swaps.
  function renamePlan(pairs, count = () => 0) {
    const real = pairs.filter(p => p.from && p.to && p.from !== p.to);
    const froms = new Set(real.map(p => p.from));
    if (new Set(real.map(p => p.to)).size !== real.length) throw new Error('多个标签不能改成同一个名称');
    if (real.some(p => froms.has(p.to))) throw new Error('名称不能互换或连环改名，请分步保存');
    return real.map(p => ({ from: p.from, to: p.to, count: count(p.from) }));
  }
  // Placement of one paper, from the names of the top-level collections it is in.
  function placement(names, presets) {
    return { inbox: names.includes(presets.inbox), domains: presets.domains.filter(d => names.includes(d.collection)).map(d => d.id) };
  }
  // target is 'inbox' or a domain id; returns collection names to add and to remove.
  function collectionPlan(names, target, presets) {
    const want = target === 'inbox' ? presets.inbox : presets.domains.find(d => d.id === target)?.collection;
    if (!want) throw new Error('未知领域');
    const managed = [presets.inbox, ...presets.domains.map(d => d.collection)];
    return { add: names.includes(want) ? [] : [want], remove: managed.filter(n => n !== want && names.includes(n)) };
  }
  // Collections are compared as id sets; only ids this operation changed may not have been touched since.
  function collectionUndo(current, before, after) {
    const b = new Set(before), a = new Set(after), c = new Set(current);
    const changed = [...new Set([...b, ...a])].filter(id => b.has(id) !== a.has(id));
    if (changed.some(id => a.has(id) !== c.has(id))) return { ok: false };
    for (const id of changed) { if (b.has(id)) c.add(id); else c.delete(id); }
    return { ok: true, collections: [...c] };
  }
  // Options shown for a selection: unrestricted ones always; restricted ones when a selected paper is in a matching
  // domain, or when any selected paper has no domain yet (inbox shows everything); tags already present stay visible.
  function visibleOptions(group, placements, present = new Set()) {
    const all = placements.some(p => p.inbox || !p.domains.length);
    const domains = new Set(placements.flatMap(p => p.domains));
    return group.options.filter(o => !o.domains || all || o.domains.some(d => domains.has(d)) || present.has(o.tag));
  }
  // records: [{ id, collections: [names], tags: [strings] }]; returns ids per problem group.
  function healthCheck(records, presets) {
    const prefixes = [...new Set([...presets.groups.map(g => g.prefix).filter(Boolean), '等级/'])];
    const valid = new Set(presets.groups.flatMap(g => g.options.map(o => o.tag)));
    const out = { noPlace: [], multiDomain: [], inboxAndDomain: [], unknownTag: [] };
    for (const r of records) {
      const p = placement(r.collections, presets), logical = r.tags.map(stripDecor);
      if (!p.inbox && !p.domains.length) out.noPlace.push(r.id);
      if (p.domains.length > 1) out.multiDomain.push(r.id);
      if (p.inbox && p.domains.length) out.inboxAndDomain.push(r.id);
      if (logical.some(t => prefixes.some(x => t.startsWith(x)) && !valid.has(t) && !ccfTag(t))) out.unknownTag.push(r.id);
    }
    return out;
  }
  const CCF_LEVELS = ['A', 'B', 'C', 'D', '未知'];
  const ccfTagFor = level => level === '未知' ? '等级/未知' : '等级/CCF' + level;
  const ccfLevel = tag => {
    const value = stripDecor(tag);
    if (value === '等级/未知') return '未知';
    const match = value.match(/^等级\/CCF([ABCD])$/);
    return match ? match[1] : null;
  };
  const ccfTag = tag => ccfLevel(tag) !== null;
  const oldCCF = tag => /^CCF\/[ABCD]$/.test(stripDecor(tag));
  const legacyCCF = tag => /^#\s*CCF[ABCD]$/i.test(String(tag == null ? '' : tag));
  const isCCF = tag => ccfTag(tag) || oldCCF(tag) || legacyCCF(tag);
  const normalizeCCF = tag => {
    const level = ccfLevel(tag); if (level) return ccfTagFor(level);
    const old = stripDecor(tag).match(/^CCF\/([ABCD])$/); if (old) return ccfTagFor(old[1]);
    const legacy = String(tag == null ? '' : tag).match(/^#\s*CCF([ABCD])$/i); if (legacy) return ccfTagFor(legacy[1].toUpperCase());
    return null;
  };
  // Side events (workshops, companions, ACL Findings, ...) never inherit the main conference rank.
  const SIDE_EVENT = /\b(workshops?|wkshps?|companion|posters?|demos?|demonstrations?|adjunct|extended abstracts|doctoral|symposium abstracts|findings)\b/i;
  const mainPart = value => String(value).replace(/\([^()]*\)|\[[^\[\]]*\]/g, ' ');
  class Catalog {
    constructor(data, aliases = {}) {
      this.data = data; this.index = new Map(); this.bags = new Map(); this.words = new Map();
      const add = (map, k, e) => { if (!k) return; if (!map.has(k)) map.set(k, new Map()); map.get(k).set(e.id, e); };
      for (const e of data.entries) {
        const names = [e.name, ...(e.aliases || []), ...(aliases[e.id] || [])];
        for (const name of [e.acronym, ...names]) add(this.index, venueKey(name), e);
        // Acronyms are too short to compare as word sets; they only match exactly.
        for (const name of names) add(this.bags, venueBag(name), e);
        this.words.set(e.id, new Set(names.flatMap(venueWords).filter(w => !VENUE_TYPE.has(w))));
      }
    }
    exact(value) { return [...(this.index.get(venueKey(value))?.values() || [])]; }
    bag(value) { return [...(this.bags.get(venueBag(value))?.values() || [])]; }
    // Pieces such as "CCS 2023" in "Proceedings of ..., CCS 2023, Copenhagen, Denmark" or "ECCV 2020" in
    // "Computer Vision – ECCV 2020". A piece that is only an acronym counts when the rest of the venue
    // shares a distinctive word with that entry, so "Some Unknown Event (CCS)" is not CCS.
    segments(value) {
      const found = [];
      for (const piece of String(value).split(/[()[\];:,–—]| - /)) {
        const key = venueKey(piece); if (!key) continue;
        const rest = venueWords(value).filter(w => !VENUE_TYPE.has(w) && !key.split(' ').includes(w));
        for (const e of this.exact(piece)) if (key !== venueKey(e.acronym) || rest.some(w => this.words.get(e.id).has(w))) found.push(e);
        found.push(...this.bag(piece));
      }
      return found;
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
      // Conflicting or abbreviated side-event metadata must never inherit the main conference rank.
      const side = values.some(v => SIDE_EVENT.test(v.replace(PRESENTATION, '$1')));
      const tiers = [v => this.exact(v), v => [...this.exact(mainPart(v)), ...this.bag(mainPart(v))], v => this.segments(v)];
      // Zotero translators often save NeurIPS/ICLR/AAAI papers as journal articles. When no journal matches,
      // the same venue string is looked up among conferences by its full name only, so a journal named like
      // "Proceedings of the ACM on Networking" never turns into a conference by a shared acronym or piece.
      const passes = kind === 'journal' ? [['journal', 3], ['conference', 2]] : [['conference', 3]];
      for (const [k, depth] of passes) {
        for (const tier of tiers.slice(0, depth)) {
          const candidates = new Map(), evidence = [];
          for (const v of values) {
            for (const e of tier(v)) if (e.kind === k && (!side || SIDE_EVENT.test(e.name))) { candidates.set(e.id, e); evidence.push(v); }
          }
          if (candidates.size === 1) return { status: 'matched', entry: [...candidates.values()][0], evidence: [...new Set(evidence)], version: this.data.version };
          if (candidates.size > 1) return { status: 'ambiguous', reason: '载体字段指向多个目录条目，请确认', candidates: [...candidates.values()] };
        }
      }
      if (side) return { status: 'unmatched', reason: '检测到 Workshop / Companion / 附属活动，不能继承主会等级' };
      return { status: 'unmatched', reason: '内置目录未精确匹配；可手动搜索目录确认' };
    }
    search(query) {
      const q = normalize(query); if (!q) return [];
      return this.data.entries.filter(e => normalize([e.name, e.acronym, ...(e.aliases || [])].join(' ')).includes(q)).slice(0, 25);
    }
  }
  function ccfPlan(tags, result, record, fingerprint, opts = {}) {
    const prefix = opts.prefix || '';
    const fallback = opts.fallback || '等级/未知';
    const allowFallback = opts.allowFallback !== false;
    if (record?.locked) return { status: 'locked' };
    const existing = tags.filter(t => isCCF(t.tag));
    // Old formats and decorations collapse to one logical tag, so a single owned tag can be replaced.
    const unique = [...new Set(existing.map(t => normalizeCCF(t.tag)).filter(Boolean))];
    const owned = !!record?.ownedTag && unique.length === 1 && unique[0] === record.ownedTag;
    if (existing.length && !owned) return { status: 'manual', reason: '已有人工或旧版 CCF 标签，保留并等待确认' };
    let target;
    if (result.status === 'matched') {
      target = ccfTagFor(result.entry.rank);
    } else {
      const level = owned ? ccfLevel(record.ownedTag) : null;
      if (owned && level && level !== '未知' && (record.fingerprint !== fingerprint || record.status === 'stale')) {
        return { status: 'stale', reason: '载体信息变化，旧等级需人工核对' };
      }
      if (!allowFallback) {
        if (owned) return { status: 'apply', tags: tagsSorted(tags), ownedTag: record.ownedTag };
        return result;
      }
      target = fallback;
    }
    const updated = tags.filter(t => !isCCF(t.tag));
    const decorated = decorate(target, prefix);
    if (!updated.some(t => t.tag === decorated)) updated.push({ tag: decorated, type: 0 });
    return { status: 'apply', tags: tagsSorted(updated), ownedTag: target };
  }
  function ccfManual(tags, level, prefix = '') {
    if (!CCF_LEVELS.includes(level)) throw new Error('未知 CCF 等级');
    const updated = tags.filter(t => !isCCF(t.tag));
    updated.push({ tag: decorate(ccfTagFor(level), prefix), type: 0 });
    return tagsSorted(updated);
  }
  const api = { normalize, venueKey, tagsSorted, tagEdit, undoPatch, validatePresets, placement, collectionPlan, collectionUndo, visibleOptions, healthCheck, Catalog, ccfPlan, ccfManual,
    ccfTag, ccfLevel, isCCF, normalizeCCF, oldCCF, legacyCCF, stripDecor, decorate, ccfTagFor, CCF_LEVELS };
  Object.assign(api, { coloredTags, colorPlan, renamePlan, MAX_COLORS });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ResearchTagsCore = api;
})(this);

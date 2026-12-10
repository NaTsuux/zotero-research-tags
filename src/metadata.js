/* Pure metadata logic shared by Zotero and Node tests. No network or Zotero dependency. */
(function (root) {
  'use strict';
  const CORE_FIELDS = ['itemType', 'creators', 'date', 'container', 'publisher', 'place', 'doi'];
  const MERGE_FIELDS = [...CORE_FIELDS, 'title', 'pages', 'volume', 'issue', 'issn', 'isbn', 'language', 'url', 'abstractNote'];
  const PUBLICATION_TYPES = ['journalArticle', 'conferencePaper', 'preprint', 'bookSection', 'book', 'report', 'thesis'];
  const CONTAINER_FIELD = {
    journalArticle: 'publicationTitle', conferencePaper: 'proceedingsTitle',
    bookSection: 'bookTitle', preprint: 'repository', book: 'seriesTitle'
  };
  const PUBLISHER_FIELD = {
    book: 'publisher', bookSection: 'publisher', report: 'institution', thesis: 'university',
    journalArticle: 'publisher', conferencePaper: 'publisher'
  };
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

  function containerFieldFor(itemType) { return CONTAINER_FIELD[itemType] || null; }
  function publisherFieldFor(itemType) { return PUBLISHER_FIELD[itemType] || null; }
  const SCALAR_FIELD = {
    date: 'date', title: 'title', pages: 'pages', volume: 'volume', issue: 'issue',
    issn: 'ISSN', isbn: 'ISBN', language: 'language', url: 'url', abstractNote: 'abstractNote'
  };
  function fieldFor(key, itemType) {
    if (SCALAR_FIELD[key]) return SCALAR_FIELD[key];
    if (key === 'doi') return 'DOI';
    if (key === 'place') return 'place';
    if (key === 'container') return containerFieldFor(itemType);
    if (key === 'publisher') return publisherFieldFor(itemType);
    return null;
  }
  function applicableFields(itemType) {
    const keys = ['itemType', 'creators', 'date', 'doi', 'place'];
    if (containerFieldFor(itemType)) keys.push('container');
    if (publisherFieldFor(itemType)) keys.push('publisher');
    return keys;
  }
  const FIELD_LABELS = {
    itemType: '条目类型', title: '标题', creators: '作者', date: '日期', container: '载体',
    publisher: '出版者', place: '地点', doi: 'DOI', pages: '页码', volume: '卷', issue: '期',
    issn: 'ISSN', isbn: 'ISBN', language: '语言', url: '链接', abstractNote: '摘要'
  };
  function fieldLabel(key, itemType) {
    if (key === 'container') {
      const f = containerFieldFor(itemType);
      if (f === 'proceedingsTitle') return '会议论文集';
      if (f === 'bookTitle') return '图书';
      if (f === 'repository') return '预印本平台';
      if (f === 'seriesTitle') return '丛书';
      return '期刊';
    }
    if (key === 'publisher') {
      const f = publisherFieldFor(itemType);
      if (f === 'institution') return '机构';
      if (f === 'university') return '授予单位';
      return '出版社';
    }
    return FIELD_LABELS[key] || key;
  }
  function displayValue(key, value, itemType) {
    if (key === 'creators') {
      const names = (normalizeCreators(value) || []).map(c => [c.firstName, c.lastName].filter(Boolean).join(' '));
      return names.length > 6 ? names.slice(0, 6).join('、') + ` 等 ${names.length} 人` : names.join('、');
    }
    const raw = text(value);
    if (key === 'abstractNote' && raw.length > 160) return raw.slice(0, 160) + '…';
    return raw;
  }

  const text = value => String(value == null ? '' : value).trim();
  const norm = value => text(value).normalize('NFKC').toLowerCase()
    .replace(/&/g, ' and ').replace(/[’'`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');

  function cleanDOI(value) {
    return text(value)
      .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
      .replace(/^doi:\s*/i, '')
      .replace(/\s+/g, '')
      .replace(/[.,;]+$/, '')
      .trim();
  }
  function formatDateParts(year, month, day) {
    if (!isFinite(year) || year <= 0) return '';
    const y = String(year).padStart(4, '0');
    if (!isFinite(month) || month < 1 || month > 12) return y;
    const m = String(month).padStart(2, '0');
    if (!isFinite(day) || day < 1 || day > 31) return `${y}-${m}`;
    return `${y}-${m}-${String(day).padStart(2, '0')}`;
  }
  // Conservative date normalization: strips time/zone and only rewrites forms we can parse.
  function normalizeDate(value) {
    let raw = text(value); if (!raw) return '';
    // Drop time and timezone parts so "2026-09-01T12:34:56Z" becomes "2026-09-01".
    raw = raw.replace(/[T ]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i, '').replace(/Z$/i, '').trim();
    if (!raw) return '';
    let m = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (m) return formatDateParts(+m[1], +m[2], +m[3]);
    m = raw.match(/^(\d{4})[-/.](\d{1,2})$/);
    if (m) return formatDateParts(+m[1], +m[2]);
    m = raw.match(/^(\d{4})$/);
    if (m) return formatDateParts(+m[1]);
    m = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return formatDateParts(+m[1], +m[2], +m[3]);
    m = raw.match(/^(\d{1,2})\s+([A-Za-z]{3,})\.?,?\s+(\d{4})$/);
    if (m) { const mo = MONTHS[m[2].slice(0, 3).toLowerCase()]; if (mo) return formatDateParts(+m[3], mo, +m[1]); }
    m = raw.match(/^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
    if (m) { const mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; if (mo) return formatDateParts(+m[3], mo, +m[2]); }
    m = raw.match(/^([A-Za-z]{3,})\.?\s+(\d{4})$/);
    if (m) { const mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; if (mo) return formatDateParts(+m[2], mo); }
    return raw;
  }
  function yearOf(value) { const m = text(value).match(/(\d{4})/); return m ? +m[1] : null; }
  function normalizePages(value) {
    const raw = text(value); if (!raw) return '';
    return raw.replace(/[–—−]/g, '-').replace(/\s*-\s*/g, '-').replace(/-{2,}/g, '-').replace(/\s+/g, ' ').trim();
  }
  function normalizeSerial(value) {
    return text(value).replace(/^(?:vol(?:ume)?|no(?:\.|mber)?|issue)\s*\.?\s*/i, '').replace(/^#\s*/, '').trim();
  }
  function normalizeISSN(value) {
    const raw = text(value).replace(/[^0-9Xx]/g, '').toUpperCase();
    return raw.length === 8 ? raw.slice(0, 4) + '-' + raw.slice(4) : text(value);
  }
  function normalizeLanguage(value) {
    const raw = text(value); if (!raw) return '';
    const m = raw.match(/^[A-Za-z]{2,3}(?:[-_][A-Za-z]{2,4})?$/);
    return m ? raw.replace('_', '-').toLowerCase() : raw;
  }
  function normalizeCreators(creators) {
    if (!Array.isArray(creators)) return [];
    const out = [];
    for (const c of creators) {
      if (!c) continue;
      const creatorType = text(c.creatorType || c.creatorTypeID || 'author') || 'author';
      if (c.name || c.fieldMode === 1) {
        const name = text(c.name || c.lastName);
        if (name) out.push({ lastName: name, firstName: '', creatorType, fieldMode: 1 });
        continue;
      }
      const firstName = text(c.firstName), lastName = text(c.lastName || c.family);
      if (!lastName && !firstName) continue;
      out.push({ firstName, lastName: lastName || firstName, creatorType });
    }
    return out;
  }
  function normalizeRecord(record, itemType) {
    const type = text(record && record.itemType) || itemType || '';
    const out = {
      itemType: type,
      title: text(record && record.title),
      creators: normalizeCreators(record && record.creators),
      date: normalizeDate(record && record.date),
      container: text(record && record.container),
      publisher: text(record && record.publisher),
      place: text(record && record.place),
      doi: cleanDOI(record && record.doi),
      pages: normalizePages(record && record.pages),
      volume: normalizeSerial(record && record.volume),
      issue: normalizeSerial(record && record.issue),
      issn: normalizeISSN(record && record.issn),
      isbn: text(record && record.isbn),
      language: normalizeLanguage(record && record.language),
      url: text(record && record.url),
      abstractNote: text(record && record.abstractNote)
    };
    if (isPublishedType(type) && !isPreprint(out) && isPreprintDOI(out.doi)) {
      out.doi = '';
      if (/arxiv\.org|10\.48550\/arxiv\./i.test(out.url)) out.url = '';
    }
    return out;
  }
  function isEmpty(key, value) {
    if (key === 'creators') return !Array.isArray(value) || value.length === 0;
    if (key === 'itemType') return !value || value === 'document';
    return value == null || text(value) === '';
  }
  function completeness(record, itemType) {
    const type = (record && record.itemType) || itemType || '';
    const keys = applicableFields(type);
    const missing = keys.filter(k => isEmpty(k, record && record[k]));
    return { score: keys.length ? (keys.length - missing.length) / keys.length : 0, present: keys.length - missing.length, total: keys.length, missing };
  }
  function titleSimilarity(a, b) {
    const x = norm(a), y = norm(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    const A = new Set(x.split(' ')), B = new Set(y.split(' '));
    let inter = 0; for (const w of A) if (B.has(w)) inter++;
    const union = A.size + B.size - inter;
    return union ? inter / union : 0;
  }
  function authorMatch(a, b) {
    const last = list => (list || []).map(c => norm(c.lastName || c.name).split(' ').pop()).filter(Boolean);
    const x = last(a), y = last(b);
    if (!x.length || !y.length) return false;
    const overlap = new Set(x.filter(n => y.includes(n))).size;
    const shorter = Math.min(new Set(x).size, new Set(y).size);
    // A single shared collaborator does not establish identity for two large teams.
    return x[0] === y[0] ? (shorter <= 2 || overlap / shorter >= 0.5) : (overlap >= 2 && overlap / shorter >= 0.6);
  }
  function yearMatch(a, b, tolerance = 1) {
    const x = yearOf(a), y = yearOf(b);
    if (x == null || y == null) return false;
    return Math.abs(x - y) <= tolerance;
  }
  function accept(current, candidate, opts = {}) {
    const titleFloor = opts.titleFloor == null ? 0.95 : opts.titleFloor;
    const titleOnlyFloor = opts.titleOnlyFloor == null ? 0.98 : opts.titleOnlyFloor;
    const tolerance = opts.yearTolerance == null ? 1 : opts.yearTolerance;
    const a = cleanDOI(current && current.doi), b = cleanDOI(candidate && candidate.doi);
    if (a && b && a.toLowerCase() === b.toLowerCase()) {
      return { ok: true, confidence: 'identifier', overwrite: true, similarity: 1, reason: 'DOI 一致' };
    }
    const similarity = titleSimilarity(current && current.title, candidate && candidate.title);
    const author = authorMatch(current && current.creators, candidate && candidate.creators);
    const hasAuthors = !isEmpty('creators', current && current.creators) && !isEmpty('creators', candidate && candidate.creators);
    if (hasAuthors && !author) return { ok: false, confidence: 'none', overwrite: false, similarity, reason: '作者不一致' };
    if (isPublished(current) && isPublished(candidate) && !samePublication(current, candidate)) return { ok: false, confidence: 'none', overwrite: false, similarity, reason: '不同的正式出版版本' };
    if (opts.linkedIdentifier && author && similarity >= 0.3) return { ok: true, confidence: 'identifier-link', overwrite: true, similarity, reason: 'arXiv 明确关联正式 DOI · 作者一致' };
    const year = yearMatch(current && current.date, candidate && candidate.date, tolerance);
    if (similarity >= titleFloor && (author || year)) {
      return { ok: true, confidence: 'fuzzy', overwrite: true, similarity,
        reason: `标题相似度 ${similarity.toFixed(2)}${author ? ' · 作者一致' : ''}${year ? ' · 年份一致' : ''}` };
    }
    const thinCurrent = isEmpty('creators', current && current.creators) && isEmpty('date', current && current.date);
    if (similarity >= titleOnlyFloor && thinCurrent) {
      return { ok: true, confidence: 'title-only', overwrite: false, similarity,
        reason: `标题近乎一致（${similarity.toFixed(2)}）但缺少作者/年份，仅补空不覆盖` };
    }
    const why = !text(current && current.title) ? '缺少标题，无法校验模糊匹配'
      : `标题相似度 ${similarity.toFixed(2)}，低于 ${titleFloor}`;
    return { ok: false, confidence: 'none', overwrite: false, similarity, reason: why };
  }
  function equal(key, a, b) {
    if (key === 'creators') return JSON.stringify(normalizeCreators(a)) === JSON.stringify(normalizeCreators(b));
    if (key === 'doi') return cleanDOI(a).toLowerCase() === cleanDOI(b).toLowerCase();
    if (key === 'date') return normalizeDate(a) === normalizeDate(b);
    return text(a) === text(b);
  }
  // A record that only describes a preprint/repository version (arXiv, bioRxiv, ...).
  // Identity is decided by the item type and venue, not by the DOI/URL: many formally published
  // papers legitimately carry an arXiv DOI or link.
  // DBLP and OpenReview call arXiv "CoRR"; OpenReview also mirrors DBLP's "OpenReview.net/Archive" and IACR ePrint.
  const PREPRINT_RE = /arxiv|biorxiv|medrxiv|preprint|ssrn|researchgate|zenodo|osf\b|hal\b|\bcorr\b|eprint|openreview\.net\/archive/i;
  function isPreprint(record) {
    if (!record) return false;
    if (record.itemType === 'preprint') return true;
    return PREPRINT_RE.test(text(record.container)) || (!text(record.container) && (isPreprintDOI(record.doi) || /arxiv\.org\//i.test(text(record.url))));
  }
  const PUBLISHED_TYPES = ['journalArticle', 'conferencePaper', 'bookSection', 'book'];
  function isPublishedType(type) { return PUBLISHED_TYPES.includes(text(type)); }
  function isPreprintDOI(doi) { return /^10\.48550\/arxiv\./i.test(cleanDOI(doi)); }
  function isPublished(record) { return !!record && isPublishedType(record.itemType) && !isPreprint(record) && !!(text(record.container) || (cleanDOI(record.doi) && !isPreprintDOI(record.doi))); }
  // The Zotero runtime installs the CCF catalog here, so "NeurIPS 2023", "Advances in Neural Information
  // Processing Systems 36" and "neural information processing systems" are recognised as one venue.
  let catalogVenue = () => null;
  function setCatalogVenue(fn) { catalogVenue = fn || (() => null); }
  function samePublication(a, b) {
    if (!a || !b || isPreprint(a) !== isPreprint(b)) return false;
    const x = cleanDOI(a.doi).toLowerCase(), y = cleanDOI(b.doi).toLowerCase();
    if (x && y && !isPreprintDOI(x) && !isPreprintDOI(y)) return x === y;
    const venue = value => norm(value).replace(/\b(?:19|20)\d{2}\b/g, '').trim();
    const av = venue(a.container), bv = venue(b.container);
    // Translators often save conference papers as journal articles, so one catalog venue outranks the item type.
    const ca = av && catalogVenue(a), cb = bv && catalogVenue(b);
    if (ca && cb) { if (ca !== cb) return false; }
    else {
      if (a.itemType && b.itemType && a.itemType !== b.itemType) return false;
      const sameURL = text(a.url) && text(a.url).replace(/\/$/, '') === text(b.url).replace(/\/$/, '');
      const venueWords = value => value.split(' ').filter(w => !/^(?:\d+|\d+(?:st|nd|rd|th)|symposium|conference|international|proceedings|the|of|on)$/.test(w));
      const aw = venueWords(av), bw = venueWords(bv);
      const contained = aw.length >= 2 && bw.length >= 2 && (aw.every(w => bw.includes(w)) || bw.every(w => aw.includes(w)));
      // DBLP-style abbreviations: "IEEE Netw." is "IEEE Network", word by word as prefixes in order.
      const abbreviates = (s, l) => { let i = 0; for (const w of s) { while (i < l.length && !l[i].startsWith(w)) i++; if (i++ >= l.length) return false; } return s.length >= 2; };
      if (av && bv && titleSimilarity(av, bv) < 0.75 && !sameURL && !contained && !abbreviates(aw, bw) && !abbreviates(bw, aw)) return false;
    }
    const ay = yearOf(a.date), by = yearOf(b.date);
    if (ay && by && Math.abs(ay - by) > 1) return false;
    return true;
  }
  const VERSION_FIELDS = ['itemType', 'container', 'publisher', 'place', 'date', 'doi', 'url', 'pages', 'volume', 'issue', 'issn', 'isbn'];
  // Field-level diff. Never proposes blanking: empty candidates are ignored entirely.
  // `guardPreprint` stops a preprint-only record from overwriting the identity of an item that is
  // already a published paper (type, venue, date, DOI, URL), so arXiv can never downgrade it.
  function merge(current, candidate, opts = {}) {
    const overwrite = !!opts.overwrite;
    const guard = opts.guardPreprint && isPublished(current) && isPreprint(candidate);
    const guarded = VERSION_FIELDS;
    const upgrade = overwrite && isPreprint(current) && isPublished(candidate);
    const cleanLegacy = overwrite && isPublished(current) && isPublished(candidate) && samePublication(current, candidate);
    const blockedUpgrade = !overwrite && isPreprint(current) && isPublished(candidate);
    const fields = {}, apply = [], skipped = [];
    for (const key of MERGE_FIELDS) {
      if ((guard || blockedUpgrade) && guarded.includes(key)) continue;
      let proposed = candidate ? candidate[key] : undefined;
      if (isEmpty(key, proposed)) {
        const obsoleteIdentifier = cleanLegacy && ((key === 'doi' && isPreprintDOI(current.doi)) || (key === 'url' && /arxiv\.org|10\.48550\/arxiv\./i.test(text(current.url))));
        if (!(upgrade && VERSION_FIELDS.includes(key)) && !obsoleteIdentifier) continue;
        if (isEmpty(key, current && current[key])) continue;
        proposed = '';
      }
      const existing = current ? current[key] : undefined;
      if (equal(key, existing, proposed)) continue;
      const willFill = isEmpty(key, existing);
      fields[key] = { current: existing == null ? '' : existing, proposed, willFill };
      if (willFill || overwrite) apply.push(key); else skipped.push(key);
    }
    return { fields, apply, skipped };
  }
  // Field-by-field merge of several source records, in source-priority order.
  // The first record with a title becomes the base (keeps identity coherent); any field the
  // base leaves empty is filled from the next source that has a non-empty value.
  function mergeSources(candidates) {
    let list = (candidates || []).filter(c => c && c.record);
    if (!list.length) return null;
    const base = list.find(c => !isEmpty('title', c.record.title)) || list[0];
    list = list.filter(c => c === base || titleSimilarity(base.record.title, c.record.title) >= 0.95);
    list = list.map(c => {
      if (c === base || samePublication(base.record, c.record)) return c;
      const record = { ...c.record };
      for (const key of VERSION_FIELDS) record[key] = '';
      return { ...c, record };
    });
    const merged = {};
    for (const key of MERGE_FIELDS) {
      let value = base.record[key];
      if (isEmpty(key, value)) {
        for (const c of list) { if (!isEmpty(key, c.record[key])) { value = c.record[key]; break; } }
      }
      merged[key] = value;
    }
    return { record: normalizeRecord(merged, base.record.itemType), sources: [...new Set(list.map(c => c.source))] };
  }
  // Build the per-field review list shown to the user after a repair.
  function reviewFrom(plan, currentType, candidateType) {
    const type = candidateType || currentType;
    return Object.keys(plan.fields).map(key => {
      const f = plan.fields[key];
      return {
        key, label: fieldLabel(key, type), type: f.willFill ? 'fill' : 'conflict',
        choice: plan.apply.includes(key) ? 'new' : 'old',
        oldText: displayValue(key, f.current, currentType), newText: displayValue(key, f.proposed, type),
        oldValue: f.current, newValue: f.proposed
      };
    });
  }
  // Validate identity before preferring published candidates over preprints.
  // Separate formal publication versions are never combined.
  function selectCandidate(current, candidates, opts = {}) {
    const floor = opts.floor == null ? 0.7 : opts.floor;
    const currentDOI = cleanDOI(current && current.doi).toLowerCase();
    const scored = (candidates || []).filter(c => c && c.record).map(c => {
      const doi = cleanDOI(c.record.doi).toLowerCase();
      const verdict = accept(current, c.record, { linkedIdentifier: c.linkedIdentifier === true });
      return { ...c, doiMatch: !!(currentDOI && doi && currentDOI === doi), verdict,
        similarity: titleSimilarity(current && current.title, c.record.title) };
    }).sort((a, b) => Number(b.verdict.ok) - Number(a.verdict.ok)
      || Number(isPublished(b.record)) - Number(isPublished(a.record))
      || Number(b.doiMatch) - Number(a.doiMatch)
      || Number(/publisher|url|translator/i.test(b.source || '')) - Number(/publisher|url|translator/i.test(a.source || ''))
      || b.similarity - a.similarity);
    if (!scored.length) return null;
    let best = scored[0];
    const formal = scored.filter(s => s.verdict.ok && isPublished(s.record));
    let ambiguous = !isPublished(current) && isPublished(best.record) && formal.some(s => !samePublication(best.record, s.record));
    // A conference paper and its journal extension: take the conference version. The catalog knows that
    // "Advances in NIPS" saved as a journal article is a conference; workshops are not the conference version.
    const kind = r => { const id = text(r.container) && catalogVenue(r); return id ? id.split('-')[0] : r.itemType === 'conferencePaper' && !/\bworkshops?\b/i.test(text(r.container)) ? 'conference' : r.itemType === 'journalArticle' ? 'journal' : ''; };
    const conference = formal.filter(s => kind(s.record) === 'conference');
    if (ambiguous && conference.length && formal.every(s => samePublication(conference[0].record, s.record) || kind(s.record) === 'journal')) {
      best = conference[0]; ambiguous = false;
    }
    const accepted = !ambiguous && best.verdict.ok && (best.doiMatch || best.verdict.confidence === 'identifier-link' || best.similarity >= floor);
    const same = scored.filter(s => s.verdict.ok && (s === best || samePublication(best.record, s.record) || isPreprint(s.record)));
    return { best, accepted, same, scored, floor, ambiguous };
  }
  // ---- source mappers (pure) ---------------------------------------------
  function creatorsFrom(rows, pick) {
    const out = [];
    for (const row of rows || []) {
      const c = pick(row); if (!c) continue;
      const lastName = text(c.family || c.lastName || c.name);
      const firstName = text(c.given || c.firstName);
      if (lastName || firstName) out.push({ firstName, lastName: lastName || firstName, creatorType: 'author' });
    }
    return out;
  }
  function dateFromParts(parts) {
    if (!Array.isArray(parts) || !parts.length) return '';
    return formatDateParts(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }
  const stripMarkup = value => text(value).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  function fromTranslator(raw) {
    if (!raw) return null;
    const rec = normalizeRecord({
      itemType: raw.itemType, title: raw.title, creators: raw.creators, date: raw.date,
      container: raw.publicationTitle || raw.proceedingsTitle || raw.conferenceName
        || raw.bookTitle || raw.repository || raw.seriesTitle,
      publisher: raw.publisher || raw.institution || raw.university, place: raw.place,
      doi: raw.DOI || (text(raw.extra).match(/^DOI:\s*(\S+)/im) || [])[1], pages: raw.pages, volume: raw.volume, issue: raw.issue,
      issn: raw.ISSN, isbn: raw.ISBN, language: raw.language, url: raw.url, abstractNote: raw.abstractNote
    });
    return rec;
  }
  function fromCrossref(item) {
    if (!item) return null;
    const authors = (item.author || []).map(a => ({ firstName: a.given, lastName: a.family || a.name, creatorType: 'author' }));
    return normalizeRecord({
      itemType: crossrefType(item.type), title: Array.isArray(item.title) ? item.title[0] : item.title,
      creators: authors, date: ['published-online', 'published-print', 'published', 'issued'].map(k => dateFromParts(item[k] && item[k]['date-parts'] && item[k]['date-parts'][0])).find(Boolean) || '',
      container: Array.isArray(item['container-title']) ? item['container-title'][0] : item['container-title'],
      publisher: item.publisher, place: item['publisher-location'], doi: item.DOI,
      pages: item.page, volume: item.volume, issue: item.issue,
      isbn: Array.isArray(item.ISBN) ? item.ISBN[0] : item.ISBN,
      issn: Array.isArray(item.ISSN) ? item.ISSN[0] : item.ISSN, language: item.language, url: item.URL,
      abstractNote: stripMarkup(item.abstract)
    });
  }
  function crossrefType(type) {
    const t = text(type).toLowerCase();
    if (t === 'journal-article') return 'journalArticle';
    if (t === 'proceedings-article') return 'conferencePaper';
    if (t === 'book-chapter') return 'bookSection';
    if (t === 'book' || t === 'monograph') return 'book';
    if (t === 'report') return 'report';
    if (t === 'dissertation') return 'thesis';
    if (t === 'posted-content') return 'preprint';
    return null;
  }
  function openAlexType(type) {
    const t = text(type).toLowerCase();
    if (t === 'article' || t === 'review') return 'journalArticle';
    if (t === 'conference-paper' || t === 'proceedings-article') return 'conferencePaper';
    if (t === 'book-chapter') return 'bookSection';
    if (t === 'book') return 'book';
    if (t === 'report') return 'report';
    if (t === 'dissertation') return 'thesis';
    if (t === 'preprint' || t === 'posted-content') return 'preprint';
    return null;
  }
  function fromOpenAlex(work) {
    if (!work) return null;
    const authors = (work.authorships || []).map(a => {
      const name = text(a && a.author && a.author.display_name); if (!name) return null;
      const parts = name.split(/\s+/);
      return { firstName: parts.length > 1 ? parts.slice(0, -1).join(' ') : '', lastName: parts.length > 1 ? parts[parts.length - 1] : name, creatorType: 'author' };
    }).filter(Boolean);
    const primary = work.primary_location || {};
    const locations = [primary, ...(work.locations || [])];
    const formal = locations.find(l => l && l.source && l.source.type !== 'repository' && !PREPRINT_RE.test(text(l.source.display_name)) && (l.version === 'publishedVersion' || ['journal', 'conference'].includes(l.source.type)));
    const location = formal || primary;
    const source = location.source;
    const repository = source && (source.type === 'repository' || PREPRINT_RE.test(text(source.display_name)));
    const primaryPreprint = primary.source && (primary.source.type === 'repository' || PREPRINT_RE.test(text(primary.source.display_name)));
    const type = repository ? 'preprint' : source && source.type === 'conference' ? 'conferencePaper' : source && source.type === 'journal' ? 'journalArticle' : openAlexType(work.type);
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text(work.publication_date));
    return normalizeRecord({
      itemType: type, title: work.display_name || work.title, creators: authors,
      date: formal && primaryPreprint ? '' : m ? formatDateParts(+m[1], +m[2], +m[3]) : (work.publication_year ? String(work.publication_year) : ''),
      container: source && source.display_name, publisher: source && source.host_organization_name,
      // Without a publisher DOI, OpenAlex reports a repository copy's DOI (ETH, Cambridge Apollo) as the work DOI.
      doi: locations.some(l => l && l.source && l.source.type === 'repository' && l.landing_page_url === work.doi) ? '' : work.doi,
      issn: source && source.issn_l, language: work.language, url: location.landing_page_url || work.doi || work.id,
      volume: work.biblio && work.biblio.volume, issue: work.biblio && work.biblio.issue,
      pages: work.biblio && [work.biblio.first_page, work.biblio.last_page].filter(Boolean).join('-'),
      abstractNote: ''
    });
  }
  function fromSemanticScholar(paper) {
    if (!paper) return null;
    const authors = (paper.authors || []).map(a => {
      const name = text(a && a.name); if (!name) return null;
      const parts = name.split(/\s+/);
      return { firstName: parts.length > 1 ? parts.slice(0, -1).join(' ') : '', lastName: parts.length > 1 ? parts[parts.length - 1] : name, creatorType: 'author' };
    }).filter(Boolean);
    const venue = paper.publicationVenue || {};
    // publicationVenue names the main conference even for its workshops; the venue string keeps "Workshop".
    const container = (/\bworkshops?\b/i.test(text(paper.venue)) && paper.venue) || venue.name || (paper.journal && paper.journal.name) || paper.venue;
    const ids = paper.externalIds || {};
    const preprint = PREPRINT_RE.test(text(container)) || (!text(container) && (!ids.DOI || isPreprintDOI(ids.DOI)) && ids.ArXiv);
    const type = preprint ? 'preprint' : venue.type === 'conference' || (paper.publicationTypes || []).includes('Conference') ? 'conferencePaper' : venue.type === 'journal' || paper.journal ? 'journalArticle' : null;
    // A formal venue on a record identified only by arXiv (BLIP: ICML venue, arXiv DOI, CoRR DBLP id): the dates
    // and the "ArXiv abs/2201.12086" journal details belong to the preprint. normalizeRecord drops the arXiv DOI.
    const arxivOnly = !preprint && ids.ArXiv && (!ids.DOI || isPreprintDOI(ids.DOI));
    const journal = paper.journal && !PREPRINT_RE.test(text(paper.journal.name)) && !/^abs\//i.test(text(paper.journal.volume)) ? paper.journal : {};
    return normalizeRecord({
      itemType: type, title: paper.title, creators: authors,
      date: arxivOnly ? '' : paper.publicationDate || (isFinite(paper.year) ? String(paper.year) : ''),
      container: container || (preprint ? 'arXiv' : ''), publisher: '',
      doi: ids.DOI, url: preprint && ids.ArXiv ? 'https://arxiv.org/abs/' + ids.ArXiv : paper.url,
      pages: journal.pages, volume: journal.volume,
      abstractNote: paper.abstract
    });
  }
  function fromOpenReview(note) {
    if (!note) return null;
    const c = note.content || {};
    const val = k => (c[k] && (c[k].value !== undefined ? c[k].value : c[k]));
    // "Public_Article" notes list authors as { fullname, username } objects instead of strings.
    const authors = (val('authors') || []).map(a => {
      const name = text(a && typeof a === 'object' ? a.fullname : a), parts = name.split(/\s+/);
      return { firstName: parts.length > 1 ? parts.slice(0, -1).join(' ') : '', lastName: parts.length > 1 ? parts[parts.length - 1] : name, creatorType: 'author' };
    }).filter(a => a.lastName);
    const venue = text(val('venue') || val('venueid')), bib = text(val('_bibtex'));
    // The note's BibTeX tells journal from proceedings ("IEEE Netw. 2025" mirrored from DBLP is an @article) and names
    // the proceedings ("Thirty-seventh Conference on Neural Information Processing Systems") behind a label such as
    // "NeurIPS 2023 poster".
    const type = !venue || PREPRINT_RE.test(venue) || /(?:submitted|submission|under review|withdrawn|rejected)/i.test(venue) ? 'preprint'
      : /^\s*@article\b/i.test(bib) || /journal/i.test(venue) ? 'journalArticle'
      // Author-uploaded "Public_Article" notes without BibTeX ("IEEE Network") do not say which kind they are.
      : /\/public_article$/i.test(text(val('venueid'))) && !/^\s*@inproceedings\b/i.test(bib) ? '' : 'conferencePaper';
    const booktitle = (/\b(?:booktitle|journal)\s*=\s*\{([^{}]*)\}/i.exec(bib) || [])[1];
    // DBLP mirrors are created on January 1st of the listed year; that is not an upload date.
    const mirrored = /^dblp\.org\//i.test(text(val('venueid')));
    return normalizeRecord({
      itemType: type, title: val('title'), creators: authors,
      date: val('publication_date') || val('date') || (type === 'preprint' && note.cdate && !mirrored ? new Date(note.cdate).toISOString().slice(0, 10) : (venue.match(/\b(?:19|20)\d{2}\b/) || [''])[0]),
      container: type !== 'preprint' ? booktitle || venue : /\bcorr\b/i.test(venue) ? 'arXiv' : venue, publisher: '', place: '',
      doi: '', url: note.forum ? 'https://openreview.net/forum?id=' + note.forum : '',
      abstractNote: val('abstract')
    });
  }

  const api = {
    CORE_FIELDS, MERGE_FIELDS, PUBLICATION_TYPES, FIELD_LABELS, containerFieldFor, publisherFieldFor, fieldFor, applicableFields,
    fieldLabel, displayValue, norm, cleanDOI, normalizeDate, normalizePages, normalizeSerial, normalizeISSN, normalizeLanguage,
    normalizeCreators, normalizeRecord, completeness, titleSimilarity, authorMatch, yearMatch, accept, merge, mergeSources, reviewFrom, selectCandidate,
    isPreprint, isPublishedType, isPreprintDOI, isPublished, samePublication, setCatalogVenue,
    formatDateParts, yearOf, fromTranslator, fromCrossref, fromOpenAlex, fromSemanticScholar, fromOpenReview,
    crossrefType, openAlexType
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ResearchTagsMeta = api;
})(this);

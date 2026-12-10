/* Metadata completion runtime. Loaded in the bootstrap scope after core.js and metadata.js.
   Network sources: Zotero translators (DOI/arXiv/PMID/ISBN), Crossref, OpenAlex,
   Semantic Scholar, OpenReview. Never uploads PDFs; identifiers are read from the local
   indexed full text only. All writes are snapshotted so the last batch can be reverted. */
var ResearchTagsMetadata = class {
  constructor(app) {
    this.app = app;
    this.meta = ResearchTagsMeta;
    this.pref = app.pref + 'metadata.';
    this.minDelayMs = 1500;
    this.lastRequest = 0;
    this.lastBatch = [];
    this.metaBatches = [];
    this.cache = new Map();
    this.errors = [];
    this.lastError = null;
    this.httpTimeoutMs = 15000;
    this.sourceTimeoutMs = 20000;
    this.identifierTimeoutMs = 30000;
    this.itemTimeoutMs = 120000;
    this.repairableTypes = [...this.meta.PUBLICATION_TYPES, 'document', 'manuscript'];
    if (app.catalog) this.meta.setCatalogVenue(r => {
      const m = app.catalog.match({ itemType: r.itemType, publicationTitle: r.container, proceedingsTitle: r.container });
      return m.status === 'matched' ? m.entry.id : null;
    });
  }
  recordError(where, e) {
    const entry = { where, message: String((e && e.message) || e), stack: String((e && e.stack) || ''), time: new Date().toISOString() };
    this.lastError = entry;
    this.errors.push(entry);
    if (this.errors.length > 20) this.errors.shift();
    try { Zotero.logError(e); } catch (_) {}
    return entry;
  }
  clearErrors() { this.errors = []; this.lastError = null; }
  // Bounds every network/IO step so a hung request can never stall the panel or Zotero shutdown.
  withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      Zotero.Promise.delay(ms).then(() => { const e = new Error((label || '操作') + '超时（' + ms + 'ms）'); e.timeout = true; throw e; })
    ]);
  }
  errorReport() {
    if (!this.errors.length) return '（暂无错误）';
    return this.errors.slice().reverse().map((e, i) => `#${i + 1} [${e.time}] ${e.where}\n${e.message}${e.stack ? '\n' + e.stack : ''}`).join('\n\n');
  }
  setting(name, fallback) { const v = Zotero.Prefs.get(this.pref + name, true); return v === undefined ? fallback : v; }
  setSetting(name, value) { Zotero.Prefs.set(this.pref + name, value, true); }
  auto() { return this.setting('auto', true) !== false; }
  overwriteAllowed() { return this.setting('overwrite', true) !== false; }
  similarityFloor() { const v = Number(this.setting('similarity', 0.7)); return isFinite(v) && v >= 0 && v <= 1 ? v : 0.7; }
  email() { return String(this.setting('email', '') || '').trim(); }
  // Optional API keys travel only in request headers, never in URLs or error text.
  apiKey(name) { return String(this.setting(name, '') || '').trim(); }
  sources() {
    const raw = this.setting('sources', 'crossref,openalex,semanticscholar,openreview');
    return String(raw || '').split(',').map(s => s.trim()).filter(Boolean);
  }
  userAgent() { const m = this.email(); return 'ZoteroResearchTags/0.6.0' + (m ? ' (mailto:' + m + ')' : ''); }
  repairable(item) {
    return item && item.isRegularItem() && !item.deleted && !!Zotero.Libraries.get(item.libraryID)?.editable
      && this.repairableTypes.includes(Zotero.ItemTypes.getName(item.itemTypeID));
  }
  readItem(item) {
    const type = Zotero.ItemTypes.getName(item.itemTypeID);
    const get = name => { try { return item.getField(name) || ''; } catch (_) { return ''; } };
    const extraValue = name => {
      const match = get('extra').match(new RegExp('^' + name + ':\\s*(.+)$', 'im'));
      return match ? match[1].trim() : '';
    };
    const cf = this.meta.containerFieldFor(type), pf = this.meta.publisherFieldFor(type);
    // A conference paper may carry its venue in the dedicated conferenceName field.
    const container = (cf ? get(cf) : '') || (type === 'conferencePaper' ? get('conferenceName') : '');
    return {
      itemType: type, title: get('title'), creators: item.getCreators(),
      date: get('date'), container, publisher: pf ? get(pf) : '', place: get('place'),
      doi: get('DOI') || extraValue('DOI'), pages: get('pages'), volume: get('volume'), issue: get('issue'),
      issn: get('ISSN'), isbn: get('ISBN') || extraValue('ISBN'), language: get('language'), url: get('url'), abstractNote: get('abstractNote')
    };
  }
  fingerprint(item) { return JSON.stringify(this.readItem(item)); }
  snapshot(item) {
    // Type conversion can drop fields outside the normalized model (e.g. archiveID).
    const rawFields = {};
    if (typeof item.getUsedFields === 'function') {
      for (const name of item.getUsedFields(true)) rawFields[name] = item.getField(name);
    }
    return JSON.parse(JSON.stringify({ ...this.readItem(item), extra: item.getField('extra') || '', rawFields }));
  }
  validField(name, item) {
    try { const id = Zotero.ItemFields.getID(name); return !!id && Zotero.ItemFields.isValidForType(id, item.itemTypeID); }
    catch (_) { return false; }
  }
  async httpJson(url, headers) {
    const opts = { responseType: 'json', timeout: this.httpTimeoutMs, successCodes: false };
    if (headers) opts.headers = headers;
    const resp = await Zotero.HTTP.request('GET', url, opts);
    if (resp.status === 429) { const e = new Error('rate-limited'); e.rateLimit = true; throw e; }
    if (resp.status === 404) return null;
    if (resp.status < 200 || resp.status >= 300) throw new Error('HTTP ' + resp.status);
    if (resp.response == null || typeof resp.response !== 'object') throw new Error('来源未返回有效 JSON（可能被限流或要求浏览器验证）');
    return resp.response;
  }
  async pace() {
    const wait = this.minDelayMs - (Date.now() - this.lastRequest);
    if (wait > 0) await Zotero.Promise.delay(wait);
    this.lastRequest = Date.now();
  }
  async pdfText(item) {
    if (this.setting('pdf', true) === false) return '';
    try {
      const attachments = item.getAttachments();
      for (const id of attachments.slice(0, 3)) {
        const attachment = await Zotero.Items.getAsync(id);
        if (!attachment || !attachment.isPDFAttachment()) continue;
        const text = await attachment.attachmentText;
        if (text) return String(text).slice(0, 300000);
      }
    } catch (e) { Zotero.logError(e); }
    return '';
  }
  async identifiers(item) {
    const ids = {};
    const get = name => { try { return item.getField(name) || ''; } catch (_) { return ''; } };
    // Prefer the item's own DOI/ISBN fields verbatim.
    const doi = this.meta.cleanDOI(get('DOI')); if (doi) ids.DOI = doi;
    const isbn = String(get('ISBN') || '').trim(); if (isbn) ids.ISBN = isbn;
    // First occurrence wins: extractIdentifiers on a full paper returns every DOI in the
    // references, and a later one must never overwrite the paper's own identifier.
    const absorb = (value, arXiv = true) => {
      try { for (const id of Zotero.Utilities.extractIdentifiers(String(value || ''))) for (const key of Object.keys(id)) if (!ids[key] && (arXiv || key !== 'arXiv')) ids[key] = id[key]; }
      catch (_) {}
    };
    // Publisher URLs such as ieeexplore.ieee.org/document/9441498 look like old-style arXiv IDs.
    absorb(get('extra')); absorb(get('url'), /arxiv\.org\//i.test(get('url')));
    if (!ids.DOI && !ids.arXiv && !ids.PMID) {
      // Only the first page is scanned, where the paper's own identifiers live.
      const text = await this.pdfText(item); if (text) absorb(text.slice(0, 4000));
    }
    return ids;
  }
  pickIdentifier(ids, itemType) {
    if (ids.DOI) return { DOI: ids.DOI };
    if (ids.PMID) return { PMID: ids.PMID };
    if (ids.arXiv) return { arXiv: ids.arXiv };
    // ISBN identifies an entire book/proceedings, not one paper, so it must never drive a
    // paper lookup; only use it when the item itself is a book.
    if (ids.ISBN && ['book', 'bookSection'].includes(itemType)) return { ISBN: ids.ISBN };
    return null;
  }
  async resolveByIdentifier(ids, itemType) {
    const identifier = this.pickIdentifier(ids, itemType); if (!identifier) return null;
    const translate = new Zotero.Translate.Search();
    translate.setIdentifier(identifier);
    let captured = null;
    translate.setHandler('itemDone', (obj, item) => { if (!captured) captured = item; });
    const translators = await translate.getTranslators();
    if (!translators || !translators.length) return null;
    translate.setTranslator(translators);
    const items = await translate.translate({ libraryID: false, saveAttachments: false });
    const raw = captured || (items && items[0]);
    return raw ? this.meta.fromTranslator(raw) : null;
  }
  // The item's own page URL, when it is a scrapable publisher page (not a PDF or an identifier
  // resolver). This is how DOI-less venues such as USENIX get resolved to the published version.
  pageURL(item) {
    let url = '';
    try { url = String(item.getField('url') || '').trim(); } catch (_) { return ''; }
    if (!/^https?:\/\//i.test(url)) return '';
    if (/\.pdf(?:$|[?#])/i.test(url)) return '';
    if (/(?:^|\/\/)(?:dx\.)?doi\.org|arxiv\.org\/(?:abs|pdf)|\/abs\/\d{4}\.\d{4,5}/i.test(url)) return '';
    return url;
  }
  // Run Zotero's own web translator on the publisher page. USENIX/ACM/IEEE pages expose Highwire
  // metadata (citation_conference_title, ...) that the translators turn into a proper record.
  async resolveByURL(url) {
    let captured = null, embedded = null;
    await this.withTimeout(Zotero.HTTP.processDocuments([url], async (doc) => {
      embedded = this.usenixRecord(doc, url);
      if (embedded) return;
      const translate = new Zotero.Translate.Web();
      translate.setDocument(doc);
      translate.setHandler('itemDone', (obj, item) => { if (!captured) captured = item; });
      const translators = await translate.getTranslators();
      if (!translators || !translators.length) return;
      translate.setTranslator(translators[0]);
      await translate.translate({ libraryID: false, saveAttachments: false });
    }, { headers: { 'User-Agent': this.userAgent() } }), this.sourceTimeoutMs, '网页抓取');
    return embedded || (captured ? this.meta.fromTranslator(captured) : null);
  }
  // USENIX's citation tags omit month/publisher. Its embedded BibTeX is the
  // publisher's fuller citation; use only its simple scalar fields and meta-tag authors.
  usenixRecord(doc, url) {
    if (!/^https:\/\/(?:www\.)?usenix\.org\/conference\/[^/]+\/presentation\//i.test(url)) return null;
    const node = doc.querySelector('.bibtex-text-entry');
    if (!node) return null;
    const bib = node.textContent || '';
    const field = key => {
      const match = new RegExp('(?:^|[,\\n])\\s*' + key + '\\s*=\\s*(?:\\{([^{}]*)\\}|"([^"]*)"|([^,\\s}]+))', 'i').exec(bib);
      return match ? (match[1] || match[2] || match[3] || '').trim() : '';
    };
    const meta = key => doc.querySelector('meta[name="' + key + '"]')?.getAttribute('content') || '';
    const title = meta('citation_title'), container = field('booktitle') || meta('citation_conference_title');
    if (!title || !container || !/@inproceedings/i.test(bib)) return null;
    const creators = Array.from(doc.querySelectorAll('meta[name="citation_author"]')).map(n => {
      const parts = n.getAttribute('content').trim().split(/\s+/);
      return { firstName: parts.slice(0, -1).join(' '), lastName: parts.slice(-1)[0], creatorType: 'author' };
    });
    return this.meta.normalizeRecord({ itemType: 'conferencePaper', title, creators,
      container, date: [field('month'), field('year')].filter(Boolean).join(' '),
      publisher: field('publisher'), place: field('address'), isbn: field('isbn') || meta('citation_isbn'),
      pages: field('pages'), doi: field('doi'), url });
  }
  async usenix(title) {
    let links = [];
    await Zotero.HTTP.processDocuments(['https://www.usenix.org/search/site/' + encodeURIComponent(title)], doc => {
      links = Array.from(doc.querySelectorAll('.search-results a[href]')).filter(a =>
        /^https:\/\/www\.usenix\.org\/conference\/[^/]+\/presentation\//i.test(a.href)
        && this.meta.titleSimilarity(title, a.textContent) >= Math.max(0.85, this.similarityFloor()))
        .map(a => a.href).filter((url, i, all) => all.indexOf(url) === i).slice(0, 2);
    });
    return (await Promise.all(links.map(url => this.resolveByURL(url)))).filter(Boolean);
  }
  async crossref(title, author) {
    await this.pace();
    let url = 'https://api.crossref.org/works?rows=5&query.bibliographic=' + encodeURIComponent(title);
    if (author) url += '&query.author=' + encodeURIComponent(author);
    if (this.email()) url += '&mailto=' + encodeURIComponent(this.email());
    const data = await this.httpJson(url, { 'User-Agent': this.userAgent() });
    const items = data && data.message && data.message.items;
    return Array.isArray(items) ? items.map(i => this.meta.fromCrossref(i)).filter(Boolean) : [];
  }
  async openalex(title) {
    await this.pace();
    let url = 'https://api.openalex.org/works?per_page=5&search=' + encodeURIComponent(title);
    if (this.email()) url += '&mailto=' + encodeURIComponent(this.email());
    const headers = { 'User-Agent': this.userAgent() };
    if (this.apiKey('openAlexKey')) headers.Authorization = 'Bearer ' + this.apiKey('openAlexKey');
    const data = await this.httpJson(url, headers);
    return Array.isArray(data && data.results) ? data.results.map(w => {
      const record = this.meta.fromOpenAlex(w);
      if (record) record.publicationHints = (w.locations || []).map(l => l.source?.display_name || l.raw_source_name || '').filter(Boolean);
      return record;
    }).filter(Boolean) : [];
  }
  // Title match first (404 = no match); keyword search only when the match is missing or another paper.
  async semanticScholar(title) {
    const fields = 'title,abstract,venue,publicationVenue,publicationTypes,year,publicationDate,authors,externalIds,journal,url';
    const api = 'https://api.semanticscholar.org/graph/v1/paper/';
    const headers = { 'User-Agent': this.userAgent() };
    if (this.apiKey('semanticScholarKey')) headers['x-api-key'] = this.apiKey('semanticScholarKey');
    const records = data => Array.isArray(data && data.data) ? data.data.map(p => this.meta.fromSemanticScholar(p)).filter(Boolean) : [];
    await this.pace();
    const match = records(await this.httpJson(api + 'search/match?query=' + encodeURIComponent(title) + '&fields=' + fields, headers));
    if (match.some(r => this.meta.titleSimilarity(title, r.title) >= 0.9)) return match;
    await this.pace();
    return records(await this.httpJson(api + 'search?limit=5&query=' + encodeURIComponent(title) + '&fields=' + fields, headers));
  }
  async openReview(item, title) {
    await this.pace();
    let url = null;
    try {
      const itemURL = item.getField('url') || '';
      const forum = itemURL.match(/openreview\.net\/(?:forum|pdf)\?id=([^&\s]+)/i);
      if (forum) url = 'https://api2.openreview.net/notes?forum=' + encodeURIComponent(forum[1]);
      else url = 'https://api2.openreview.net/notes/search?limit=5&term=' + encodeURIComponent(title);
    } catch (_) { return []; }
    const data = await this.httpJson(url, { 'User-Agent': this.userAgent() });
    const notes = (data && data.notes) || [];
    return notes.map(n => this.meta.fromOpenReview(n)).filter(Boolean);
  }
  // arXiv's author-supplied DOI provides an additional bridge to publisher metadata.
  async arxivPublishedDOI(ids) {
    const raw = ids.arXiv || (/^10\.48550\/arxiv\.(.+)$/i.exec(ids.DOI || '') || [])[1];
    const id = String(raw || '').replace(/^arxiv:/i, '').replace(/v\d+$/, '');
    if (!/^(?:\d{4}\.\d{4,5}|[a-z.-]+\/\d{7})$/i.test(id)) return '';
    const resp = await Zotero.HTTP.request('GET', 'https://export.arxiv.org/api/query?id_list=' + encodeURIComponent(id),
      { responseType: 'document', timeout: this.httpTimeoutMs });
    const doc = resp.response;
    const node = doc && doc.getElementsByTagNameNS('http://arxiv.org/schemas/atom', 'doi')[0];
    const doi = this.meta.cleanDOI(node && node.textContent);
    return doi && !this.meta.isPreprintDOI(doi) ? doi : '';
  }
  // Every candidate is verified before version ranking. An identifier miss or an arXiv hit
  // never stops the search for the published paper.
  async resolve(item) {
    const current = this.readItem(item), candidates = [], failures = [];
    const run = async (name, fn, timeout = this.sourceTimeoutMs) => {
      try {
        const records = await this.withTimeout(fn(), timeout, '来源 ' + name);
        for (const record of (Array.isArray(records) ? records : records ? [records] : [])) {
          // An identifier extracted from a PDF reference must not silently change identity.
          if (name === 'identifier' && current.title && this.meta.titleSimilarity(current.title, record.title) < 0.3) continue;
          candidates.push({ record, source: name, linkedIdentifier: name === 'arxiv-link' });
        }
      } catch (e) { failures.push(name); this.recordError('来源 ' + name, e); }
    };
    let ids = {};
    try { ids = await this.withTimeout(this.identifiers(item), this.sourceTimeoutMs, '提取标识符'); }
    catch (e) { failures.push('identifiers'); this.recordError('提取标识符', e); }
    const identifier = this.pickIdentifier(ids, current.itemType);
    const initial = [];
    if (identifier) initial.push(run('identifier', () => this.resolveByIdentifier(ids, current.itemType), this.identifierTimeoutMs));
    const url = this.pageURL(item);
    if (url) initial.push(run('url', () => this.resolveByURL(url)));
    // Explicit arXiv links supplement title search; failure does not suppress other sources.
    if (ids.arXiv || this.meta.isPreprintDOI(ids.DOI)) initial.push(run('arxiv-link', async () => {
      const doi = await this.arxivPublishedDOI(ids);
      if (!doi) return [];
      const data = await this.httpJson('https://api.crossref.org/works/' + encodeURIComponent(doi));
      const record = data && data.message && this.meta.fromCrossref(data.message);
      return record ? [record] : [];
    }));
    await Promise.all(initial);
    const identity = current.title ? current : { ...current, title: candidates[0]?.record.title || '', creators: candidates[0]?.record.creators || current.creators };
    // BibTeX case-protection braces ({DNN}) are not part of the title and only disturb search engines.
    const title = identity.title.replace(/[{}]/g, '');
    if (title) {
      const author = (identity.creators[0] && (identity.creators[0].lastName || identity.creators[0].name)) || '';
      const sources = this.sources();
      const jobs = [];
      if (sources.includes('crossref')) jobs.push(run('crossref', () => this.crossref(title, author)));
      if (sources.includes('openalex')) jobs.push(run('openalex', () => this.openalex(title)));
      if (sources.includes('semanticscholar')) jobs.push(run('semanticscholar', () => this.semanticScholar(title)));
      if (sources.includes('openreview')) jobs.push(run('openreview', () => this.openReview(item, title)));
      await Promise.all(jobs);
    }
    const floor = this.similarityFloor();
    // Some DOI-less venues are absent from Crossref.
    // Follow venue evidence from a title/author-verified record to the publisher's own search.
    const usenixHint = /usenix/i.test((current.container || '') + ' ' + current.url) || candidates.some(c =>
      this.meta.accept(identity, c.record, { titleFloor: Math.max(floor, 0.9) }).ok
      && /usenix/i.test([c.record.container, ...(c.record.publicationHints || [])].join(' ')));
    if (title && usenixHint) await run('publisher', () => this.usenix(title));
    let pick = this.meta.selectCandidate(identity, candidates, { floor });
    // Hydrate a verified formal candidate, particularly DOI-less USENIX records.
    // Do not scrape unrelated search hits or arXiv pages as publication evidence.
    if (pick?.accepted && this.meta.isPublished(pick.best.record) && pick.best.source !== 'publisher') {
      const target = pick.best.record.url;
      if (target && /^https?:\/\//i.test(target) && target !== url && !/arxiv\.org|dblp\.org|semanticscholar\.org|openalex\.org|\.pdf(?:$|[?#])/i.test(target)) {
        await run('publisher', () => this.resolveByURL(target));
        pick = this.meta.selectCandidate(identity, candidates, { floor });
      }
    }
    const searchIncomplete = failures.length > 0;
    if (!pick?.accepted) return { record: null, source: 'query', status: pick?.ambiguous ? 'ambiguous' : searchIncomplete ? 'error' : 'no-match', searchIncomplete,
      reason: pick?.ambiguous ? '检索到多个不同的正式发表版本，无法安全确定应采用哪一篇' : searchIncomplete ? '部分来源检索失败：' + failures.join('、') + '；未能确认匹配版本' : (title ? '未找到可确认属于同一论文的候选' : '缺少标题和可解析标识符') };
    const merged = this.meta.mergeSources(pick.same);
    if (!merged) return { record: null, status: 'no-match', reason: '未找到候选' };
    const preprint = this.meta.isPreprint(merged.record);
    return { record: merged.record, source: merged.sources.join('+'), sources: merged.sources,
      similarity: pick.best.similarity, confidence: pick.best.verdict?.confidence || (pick.best.doiMatch ? 'identifier' : 'fuzzy'),
      overwrite: pick.best.verdict?.overwrite, status: 'matched', searchIncomplete,
      version: preprint ? 'preprint' : this.meta.isPublished(merged.record) ? 'published' : 'unknown',
      reason: (preprint ? '仅检索到预印本版本' : this.meta.isPublished(merged.record) ? '已匹配正式发表版本' : '已匹配记录，发表状态未确认') + (searchIncomplete ? '；部分来源检索失败：' + failures.join('、') : '') };
  }
  async applyPlan(item, plan) {
    return this.writeFields(item, plan.apply.map(key => ({ key, value: plan.fields[key].proposed })));
  }
  // Generic field writer shared by repair, review application and restore.
  async writeFields(item, entries) {
    const changed = [];
    this.app.suppress.add(item.id);
    try {
      for (const { key, value } of entries) {
        if (key === 'itemType') {
          const typeID = Zotero.ItemTypes.getID(value);
          if (typeID && item.itemTypeID !== typeID) { item.setType(typeID); changed.push('itemType'); }
        } else if (key === 'creators') {
          item.setCreators(Array.isArray(value) ? value : []); changed.push('creators');
        } else {
          const name = this.meta.fieldFor(key, Zotero.ItemTypes.getName(item.itemTypeID));
          if (!name) continue;
          // Identifiers may be in Extra on types without native DOI/ISBN fields. Update only
          // those structured lines, preserving user notes and preventing a stale arXiv DOI.
          if (key === 'doi' || key === 'isbn') {
            const extra = String(item.getField('extra') || '');
            const rest = extra.split(/\r?\n/).filter(line => !new RegExp('^' + name + ':', 'i').test(line)).join('\n');
            const native = this.validField(name, item);
            const next = !native && value ? (rest ? rest + '\n' : '') + name + ': ' + value : rest;
            if (next !== extra) { item.setField('extra', next); changed.push(key); }
            if (!native) continue;
          } else if (!this.validField(name, item)) continue;
          item.setField(name, value == null ? '' : value); changed.push(key);
        }
      }
      if (changed.length) await item.saveTx({ skipDateModifiedUpdate: true });
    } catch (e) {
      try { await item.reload(); } catch (_) {}
      throw e;
    } finally { this.app.suppress.delete(item.id); }
    return [...new Set(changed)];
  }
  async repairItem(item, opts = {}) {
    if (!this.app.alive) return { status: 'aborted' };
    if (!this.repairable(item)) return { status: 'skipped', reason: '不可补全的条目类型' };
    const key = this.app.itemKey(item);
    const prior = this.app.metadataRecords[key];
    if (prior && prior.locked) return { status: 'locked' };
    const fingerprint = this.fingerprint(item);
    // Preprints and unsuccessful/partial searches must be eligible for later publication checks.
    const age = prior ? Date.now() - Date.parse(prior.checkedAt || '') : Infinity;
    const retryAfter = prior?.searchIncomplete || ['error', 'no-match', 'ambiguous'].includes(prior?.status)
      ? 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
    if (!opts.force && prior && prior.resolverVersion === 2 && prior.fingerprint === fingerprint && age < retryAfter) return { status: 'unchanged' };
    let found;
    try { found = await this.resolve(item); }
    catch (e) { const entry = this.recordError('补全 ' + item.getField('title'), e); return { status: 'error', reason: entry.message }; }
    // Resolution can outlive a UI timeout, shutdown, or an edit made while requests were in flight.
    if (!this.app.alive || opts.cancelled) return { status: 'aborted' };
    if (this.fingerprint(item) !== fingerprint || this.app.metadataRecords[key]?.locked) return { status: 'skipped', reason: '检索期间条目已更改或锁定，请重新补全' };
    const current = this.readItem(item);
    const checked = { resolverVersion: 2, checkedAt: new Date().toISOString(), searchIncomplete: !!found?.searchIncomplete };
    if (!found || !found.record) {
      const status = found?.status || 'no-match';
      this.app.metadataRecords[key] = { ...prior, ...checked, id: item.id, fingerprint, status, reason: found?.reason, source: found?.source };
      return { status, reason: found?.reason };
    }
    const plan = this.meta.merge(current, found.record, { overwrite: this.overwriteAllowed() && found.overwrite !== false && found.confidence !== 'title-only', guardPreprint: true });
    if (!plan.apply.length) {
      this.app.metadataRecords[key] = { ...prior, ...checked, id: item.id, fingerprint, status: 'complete', source: found.source, sources: found.sources,
        confidence: found.confidence, similarity: found.similarity, reason: found.reason || (plan.skipped.length ? '已有字段已保留；候选未自动覆盖' : '元数据无变化'), locked: !!prior?.locked };
      return { status: 'complete' };
    }
    const review = this.meta.reviewFrom(plan, current.itemType, found.record.itemType);
    const snapshot = this.snapshot(item);
    const applied = await this.applyPlan(item, plan);
    const conflicts = review.filter(f => f.type === 'conflict').length;
    this.app.metadataRecords[key] = { ...checked, id: item.id, fingerprint: this.fingerprint(item), status: 'applied', source: found.source, sources: found.sources,
      confidence: found.confidence, similarity: found.similarity, reason: found.reason || (found.similarity != null ? `标题相似度 ${found.similarity.toFixed(2)}` : ''),
      applied, conflicts, snapshot, review, locked: !!prior?.locked };
    return { status: 'applied', applied, conflicts, source: found.source, confidence: found.confidence };
  }
  // User toggles a review row between the new value and the original value.
  setChoice(key, fieldKey, choice) {
    const record = this.app.metadataRecords[key];
    if (!record || !Array.isArray(record.review)) return false;
    const field = record.review.find(f => f.key === fieldKey);
    if (!field || field.type !== 'conflict') return false;
    field.choice = choice === 'old' ? 'old' : 'new';
    return true;
  }
  // Write the user's per-field choices for the given items (default is the new value).
  async applyReview(keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    let items = 0, fields = 0;
    for (const key of list) {
      const record = this.app.metadataRecords[key];
      if (!record || !Array.isArray(record.review) || !record.review.length || !record.id) continue;
      const item = await Zotero.Items.getAsync(record.id);
      if (!item || !this.repairable(item)) continue;
      const entries = record.review.map(f => ({ key: f.key, value: f.type === 'fill' || f.choice === 'new' ? f.newValue : f.oldValue }));
      const changed = await this.writeFields(item, entries);
      fields += changed.length; items++;
      record.applied = record.review.map(f => f.key);
      record.fingerprint = this.fingerprint(item);
      record.resolvedAt = new Date().toISOString();
    }
    if (items) await this.app.persist();
    return items ? `已按所选写入 ${items} 篇 / ${fields} 个字段` : '没有可应用的冲突选择';
  }
  async repair(ids, opts = {}) {
    const { items } = await this.app.resolve(ids);
    const summary = { checked: 0, applied: 0, fields: 0, conflicts: 0, complete: 0, skipped: 0, noMatch: 0, locked: 0, unchanged: 0, errors: 0 };
    const batch = [];
    for (const item of items) {
      if (!this.app.alive) break;
      summary.checked++;
      let result;
      const itemOpts = { ...opts, cancelled: false };
      try { result = await this.withTimeout(this.repairItem(item, itemOpts), this.itemTimeoutMs, '补全'); }
      catch (e) { itemOpts.cancelled = true; this.recordError('补全 ' + item.getField('title'), e); summary.errors++; continue; }
      if (result.status === 'applied') { summary.applied++; summary.fields += result.applied.length; summary.conflicts += result.conflicts || 0; batch.push({ id: item.id, key: this.app.itemKey(item) }); }
      else if (result.status === 'complete') summary.complete++;
      else if (result.status === 'locked') summary.locked++;
      else if (result.status === 'no-match' || result.status === 'ambiguous') summary.noMatch++;
      else if (result.status === 'unchanged') summary.unchanged++;
      else if (result.status === 'error') summary.errors++;
      else summary.skipped++;
      if (opts.classify !== false && result.status === 'applied') {
        try { await this.app.classify([item]); } catch (e) { this.recordError('CCF 重跑 ' + item.getField('title'), e); }
      }
    }
    if (batch.length) {
      this.lastBatch = batch;
      this.metaBatches.push({ at: new Date().toISOString(), keys: batch.map(b => b.key) });
      if (this.metaBatches.length > 10) this.metaBatches.shift();
    }
    await this.app.persist();
    return summary;
  }
  async setLocked(ids, locked) {
    const { items } = await this.app.resolve(ids);
    for (const item of items) {
      const key = this.app.itemKey(item);
      this.app.metadataRecords[key] = { ...this.app.metadataRecords[key], locked, fingerprint: locked ? this.fingerprint(item) : null };
    }
    await this.app.persist();
    return locked ? '已锁定所选论文的元数据自动补全' : '已解锁所选论文的元数据自动补全';
  }
  async restore(item, snapshot) {
    this.app.suppress.add(item.id);
    try {
      const typeID = Zotero.ItemTypes.getID(snapshot.itemType);
      if (typeID && item.itemTypeID !== typeID) item.setType(typeID);
      item.setCreators(snapshot.creators || []);
      for (const key of this.meta.MERGE_FIELDS) {
        if (key === 'creators' || key === 'itemType') continue;
        const name = this.meta.fieldFor(key, Zotero.ItemTypes.getName(item.itemTypeID));
        if (!name || !this.validField(name, item)) continue;
        item.setField(name, snapshot[key] || '');
      }
      if (Object.prototype.hasOwnProperty.call(snapshot, 'extra')) item.setField('extra', snapshot.extra);
      for (const [name, value] of Object.entries(snapshot.rawFields || {})) {
        if (this.validField(name, item)) item.setField(name, value);
      }
      await item.saveTx({ skipDateModifiedUpdate: true });
    } catch (e) { try { await item.reload(); } catch (_) {} throw e; }
    finally { this.app.suppress.delete(item.id); }
  }
  async undo() {
    // Batches are persisted, so undo still works after a Zotero restart. Older state files have no
    // batch list: fall back to every applied record that still carries a snapshot.
    let keys = this.metaBatches.length ? this.metaBatches.pop().keys
      : Object.keys(this.app.metadataRecords).filter(k => this.app.metadataRecords[k] && this.app.metadataRecords[k].snapshot);
    if (!keys.length) return '没有可撤销的元数据补全';
    let done = 0, skipped = 0;
    for (const key of keys) {
      const record = this.app.metadataRecords[key];
      if (!record || !record.snapshot || !record.id) { skipped++; continue; }
      const item = await Zotero.Items.getAsync(record.id);
      if (!item || !this.repairable(item)) { skipped++; continue; }
      await this.restore(item, record.snapshot);
      delete this.app.metadataRecords[key];
      try { await this.app.classify([item]); } catch (e) { Zotero.logError(e); }
      done++;
    }
    this.lastBatch = [];
    await this.app.persist();
    return `已还原 ${done} 篇元数据${skipped ? `；跳过 ${skipped} 篇` : ''}`;
  }
  // Revert one item from its pre-repair snapshot, independent of the batch history.
  async undoItem(key) {
    const record = this.app.metadataRecords[key];
    if (!record || !record.snapshot || !record.id) return '该条目没有可还原的快照';
    const item = await Zotero.Items.getAsync(record.id);
    if (!item || !this.repairable(item)) return '条目不可编辑，无法还原';
    await this.restore(item, record.snapshot);
    delete this.app.metadataRecords[key];
    try { await this.app.classify([item]); } catch (e) { Zotero.logError(e); }
    await this.app.persist();
    return '已还原该篇元数据';
  }
  async report(ids) {
    const { items } = await this.app.resolve(ids);
    return items.map(item => {
      const key = this.app.itemKey(item), record = this.app.metadataRecords[key] || {};
      const info = this.meta.completeness(this.readItem(item));
      return { id: item.id, title: item.getField('title'), score: info.score, missing: info.missing, status: record.status, source: record.source, reason: record.reason, locked: !!record.locked,
        conflicts: record.conflicts || 0, review: record.review || [] };
    });
  }
};

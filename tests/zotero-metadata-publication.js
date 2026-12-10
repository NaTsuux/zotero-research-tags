/* Live publication lookup; only executable in the isolated development library. */
(async () => {
  await Zotero.initializationPromise;
  if (!Zotero.DataDirectory.dir.endsWith('/.dev/test-data')) throw new Error('Only run in isolated .dev/test-data');
  const base = Zotero.DataDirectory.dir.replace(/test-data\/?$/, '');
  const result = { checks: [] };
  const check = (name, value) => { result.checks.push({ name, pass: !!value }); if (!value) throw new Error(name); };
  try {
    const app = Zotero.ResearchTags;
    check('plugin initialized', app && app.alive);
    app.setSetting('metadata.auto', false);
    const scope = { Zotero, Services, setTimeout, clearTimeout };
    for (const file of ['metadata.js', 'metadata-main.js']) Services.scriptloader.loadSubScriptWithOptions('file://' + base + '../src/' + file, { target: scope, ignoreCache: true });
    const runtime = new scope.ResearchTagsMetadata(app);
    runtime.setSetting('sources', 'crossref,openalex,semanticscholar,openreview,dblp');
    const item = new Zotero.Item('preprint');
    item.setField('title', "Dos and Don'ts of Machine Learning in Computer Security");
    item.setField('date', '2020-10-19');
    item.setField('repository', 'arXiv');
    item.setField('archiveID', '2010.09470');
    item.setField('url', 'https://arxiv.org/abs/2010.09470');
    item.setField('DOI', '10.48550/arXiv.2010.09470');
    item.setField('extra', 'My research note\narXiv: 2010.09470');
    item.setCreators([{ firstName: 'Daniel', lastName: 'Arp', creatorType: 'author' }]);
    await item.saveTx();
    const original = runtime.snapshot(item);
    result.lookup = await runtime.resolve(item);
    result.errors = runtime.errors;
    check('published version resolved', result.lookup.record?.itemType === 'conferencePaper');
    check('August 2022 publication date', result.lookup.record.date === '2022-08');
    check('official page range', result.lookup.record.pages === '3971-3988');
    check('proceedings ISBN', result.lookup.record.isbn === '978-1-939133-31-1');
    const live = result.lookup;
    runtime.resolve = async () => live;
    result.repair = await runtime.repairItem(item, { force: true });
    check('repair saved', result.repair.status === 'applied');
    check('arXiv DOI removed', !runtime.readItem(item).doi);
    check('formal type saved', Zotero.ItemTypes.getName(item.itemTypeID) === 'conferencePaper');
    check('extra preserved', item.getField('extra').includes('My research note'));
    await runtime.undoItem(app.itemKey(item));
    check('undo snapshot exact', JSON.stringify(runtime.snapshot(item)) === JSON.stringify(original));
    result.pass = true;
  } catch (error) { result.pass = false; result.error = String(error); result.stack = String(error.stack); }
  await IOUtils.writeJSON(base + 'metadata-publication-results.json', result);
  Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
})();

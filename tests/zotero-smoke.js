if (!Zotero.DataDirectory.dir.endsWith('/.dev/test-data')) throw new Error('Only run in the isolated .dev/test-data library');
(async () => {
  const base=Zotero.DataDirectory.dir.replace(/test-data\/?$/, '');
  const results=[];
  const ok=(name,condition)=>{ results.push({name,ok:!!condition}); if(!condition)throw new Error(name); };
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  try {
    await Zotero.initializationPromise;
    ok('isolated data directory',Zotero.DataDirectory.dir===base+'test-data');
    const app=Zotero.ResearchTags;ok('plugin startup',!!app?.alive);
    const w=Zotero.getMainWindow();ok('toolbar button',!!w.document.getElementById('research-tags-button'));
    ok('right click menu',!!w.document.querySelector('#zotero-itemmenu menuitem[label="科研标签与 CCF…"]'));
    const item=new Zotero.Item('journalArticle');item.setField('title','集成测试 · TIFS 论文');
    item.setField('publicationTitle','IEEE Transactions on Information Forensics and Security');item.addTag('状态/待读');await item.saveTx();
    await wait(2800);await app.tail;
    ok('new paper automatically tagged',item.hasTag('CCF/A'));
    ok('provenance stored',app.records[app.itemKey(item)].entryID==='journal-p17-2');
    await app.run(()=>app.editTags([item.id],app.groups()[0],'状态/已精读','add'));
    ok('exclusive reading state',item.hasTag('状态/已精读')&&!item.hasTag('状态/待读'));
    await app.run(()=>app.undo());ok('undo reading state',item.hasTag('状态/待读')&&!item.hasTag('状态/已精读'));
    const conf=new Zotero.Item('conferencePaper');conf.setField('title','集成测试 · Workshop');conf.setField('proceedingsTitle','IEEE Symposium on Security and Privacy Workshops');await conf.saveTx();
    await wait(2300);await app.tail;ok('workshop not tagged',!conf.getTags().some(t=>t.tag.startsWith('CCF/')));
    await app.run(()=>app.editTags([item.id,conf.id],app.groups()[1],'方法/图学习','add'));
    ok('batch tag',item.hasTag('方法/图学习')&&conf.hasTag('方法/图学习'));
    const a=new Zotero.Item('attachment');a.parentItemID=item.id;a.attachmentLinkMode=Zotero.Attachments.LINK_MODE_LINKED_URL;a.setField('title','Test linked attachment');a.setField('url','https://example.invalid/test');await a.saveTx();
    const resolved=await app.resolve([item.id,a.id]);ok('attachment parent deduplicated',resolved.items.length===1&&resolved.items[0].id===item.id);
    await w.ZoteroPane.selectItems([item.id,conf.id]);await app.open(w);await wait(800);
    ok('panel visible',w.document.getElementById('research-tags-panel').state==='open');
    ok('five tag categories rendered',w.document.querySelectorAll('.rt-host h3').length===6);
    ok('partial state rendered',!!w.document.querySelector('.rt-host [aria-pressed="mixed"]'));
    // Capture screenshot externally while this state remains visible.
    await IOUtils.writeJSON(base+'smoke-results.json',{pass:true,results});
    await IOUtils.writeJSON(base+'smoke-stage.json',{stage:'ui-ready',itemIDs:[item.id,conf.id]});
  }catch(e){await IOUtils.writeJSON(base+'smoke-results.json',{pass:false,results,error:String(e),stack:e.stack});Zotero.logError(e);}
})();

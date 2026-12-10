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
    app.setSetting('metadata.auto',false); // keep the automated run offline; the pipeline is stubbed below
    ok('ISBN ignored for papers, used for books',app.metadata.pickIdentifier({ISBN:'978-1'},'conferencePaper')===null&&!!app.metadata.pickIdentifier({ISBN:'978-1'},'book')?.ISBN);
    ok('date time stripped',app.metadata.meta.normalizeDate('2026-09-01T00:00:00Z')==='2026-09-01');
    const fakeURL=u=>({getField:n=>n==='url'?u:''});
    ok('publisher page url accepted, pdf and arXiv skipped',
      app.metadata.pageURL(fakeURL('https://www.usenix.org/conference/usenixsecurity22/presentation/arp'))==='https://www.usenix.org/conference/usenixsecurity22/presentation/arp'
      && app.metadata.pageURL(fakeURL('https://www.usenix.org/system/files/sec22-arp.pdf'))===''
      && app.metadata.pageURL(fakeURL('https://arxiv.org/abs/2010.09470'))==='');
    const w=Zotero.getMainWindow();const toolbarButton=w.document.getElementById('research-tags-button');
    ok('toolbar button',!!toolbarButton);ok('toolbar label',toolbarButton?.getAttribute('label')==='归档');
    ok('metadata toolbar button',w.document.getElementById('research-tags-metadata-button')?.getAttribute('label')==='元数据补全');
    ok('right click menu',!!w.document.querySelector('#zotero-itemmenu menuitem[label="归档与标签…"]'));
    const item=new Zotero.Item('journalArticle');item.setField('title','集成测试 · TIFS 论文');
    item.setField('publicationTitle','IEEE Transactions on Information Forensics and Security');item.addTag('状态/在读');await item.saveTx();
    await wait(2800);await app.tail;
    ok('new paper automatically tagged',item.hasTag('等级/CCFA'));
    ok('provenance stored',app.records[app.itemKey(item)].entryID==='journal-p17-2');
    await app.run(()=>app.editTags([item.id],app.groups()[0],'状态/精读','add'));
    ok('exclusive reading state',item.hasTag('状态/精读')&&!item.hasTag('状态/在读'));
    await app.run(()=>app.undo());ok('undo reading state',item.hasTag('状态/在读')&&!item.hasTag('状态/精读'));
    const conf=new Zotero.Item('conferencePaper');conf.setField('title','集成测试 · Workshop');conf.setField('proceedingsTitle','IEEE Symposium on Security and Privacy Workshops');await conf.saveTx();
    await wait(2300);await app.tail;ok('published uncatalogued venue falls back to CCFD',conf.hasTag('等级/CCFD'));
    const pre=new Zotero.Item('preprint');pre.setField('title','集成测试 · 预印本');await pre.saveTx();
    await wait(2300);await app.tail;ok('venue-less preprint stays unknown',pre.hasTag('等级/未知')&&!pre.getTags().some(t=>t.tag.startsWith('等级/CCF')));
    await app.run(()=>app.manualLevel([conf.id],'D'));
    ok('manual level writes and locks',conf.hasTag('等级/CCFD')&&app.records[app.itemKey(conf)].locked&&!conf.hasTag('等级/未知'));
    app.setSetting('etherealPrefix',true);
    await app.run(()=>app.editTags([item.id],app.groups()[1],'方法/LLM','add'));
    ok('prefixed tag written',item.hasTag('#方法/LLM'));
    app.setSetting('etherealPrefix',false);
    await app.run(()=>app.editTags([item.id],app.groups()[1],'方法/LLM','add'));
    ok('prefix migration back',item.hasTag('方法/LLM')&&!item.hasTag('#方法/LLM'));
    await app.run(()=>app.editTags([item.id],app.groups()[1],'方法/LLM','remove'));
    ok('prefix test cleanup',!item.hasTag('方法/LLM')&&!item.hasTag('#方法/LLM'));
    await app.run(()=>app.editTags([item.id,conf.id],app.groups()[1],'方法/图学习','add'));
    ok('batch tag',item.hasTag('方法/图学习')&&conf.hasTag('方法/图学习'));
    const a=new Zotero.Item('attachment');a.parentItemID=item.id;a.attachmentLinkMode=Zotero.Attachments.LINK_MODE_LINKED_URL;a.setField('title','Test linked attachment');a.setField('url','https://example.invalid/test');await a.saveTx();
    const resolved=await app.resolve([item.id,a.id]);ok('attachment parent deduplicated',resolved.items.length===1&&resolved.items[0].id===item.id);
    await w.ZoteroPane.selectItems([item.id,conf.id]);await app.open(w);await wait(800);
    ok('panel visible',w.document.getElementById('research-tags-panel').state==='open');
    ok('five tag categories rendered',w.document.querySelectorAll('.rt-host h3').length===6);
    ok('partial state rendered',!!w.document.querySelector('.rt-host [aria-pressed="mixed"]'));
    ok('manual level buttons rendered',[...w.document.querySelectorAll('.rt-host button')].some(b=>b.textContent==='CCFD'));
    ok('settings entry rendered',[...w.document.querySelectorAll('.rt-host button')].some(b=>b.textContent.includes('打开 Zotero 设置')));
    await app.openMeta(w);await wait(500);
    ok('metadata panel visible',w.document.getElementById('research-tags-metadata-panel').state==='open');
    ok('metadata controls rendered',[...w.document.querySelectorAll('#research-tags-metadata-panel .rt-host button')].some(b=>b.textContent==='补全所选'));
    ok('metadata error output rendered',!!w.document.querySelector('#research-tags-metadata-panel .rt-host textarea.rt-error'));
    // Metadata completion pipeline, with the resolver stubbed so the run stays offline.
    const meta=new Zotero.Item('conferencePaper');meta.setField('title','Guidelines for Human-AI Interaction');await meta.saveTx();
    const good={itemType:'conferencePaper',title:'Guidelines for Human-AI Interaction',
      creators:[{firstName:'Saleema',lastName:'Amershi',creatorType:'author'}],date:'2019-05-02',
      container:'Proceedings of the 2019 CHI Conference on Human Factors in Computing Systems',publisher:'ACM',place:'Glasgow',
      doi:'10.1145/3290605.3300233',pages:'1-13',volume:'',issue:'',issn:'',language:'en',url:'',abstractNote:''};
    const originalResolve=app.metadata.resolve.bind(app.metadata);
    app.metadata.resolve=async()=>({record:good,source:'stub',status:'matched'});
    const filled=await app.metadata.repair([meta.id],{force:true,classify:false});
    ok('metadata completion applied',filled.applied===1&&meta.getField('DOI')==='10.1145/3290605.3300233');
    ok('metadata fields normalized',meta.getField('proceedingsTitle').includes('CHI')&&meta.getField('pages')==='1-13'&&meta.getField('date')==='2019-05-02');
    ok('metadata creators filled',meta.getCreators()[0].lastName==='Amershi');
    const report=await app.metadata.report([meta.id]);ok('metadata report complete',report[0].score===1);
    await app.metadata.setLocked([meta.id],true);ok('metadata lock stored',!!app.metadataRecords[app.itemKey(meta)].locked);
    const lockedRun=await app.metadata.repair([meta.id],{force:true,classify:false});ok('metadata lock respected',lockedRun.locked===1);
    await app.metadata.setLocked([meta.id],false);
    const undone=await app.metadata.undo();ok('metadata undo restores snapshot',undone.includes('还原')&&!meta.getField('DOI')&&meta.getField('proceedingsTitle')==='');
    // No more match gate: conflicts are written with the new value by default, then arbitrated in the review list.
    meta.setField('proceedingsTitle','Old Venue');await meta.saveTx();
    app.metadata.resolve=async()=>({record:{...good,container:'Proceedings of a Different Venue'},source:'stub',status:'matched'});
    const conflictRun=await app.metadata.repair([meta.id],{force:true,classify:false});
    const metaKey=app.itemKey(meta),metaRecord=app.metadataRecords[metaKey];
    ok('metadata conflict applied by default',conflictRun.applied===1&&conflictRun.conflicts>=1&&meta.getField('proceedingsTitle')==='Proceedings of a Different Venue');
    ok('metadata review marks fill and conflict',metaRecord.review.some(f=>f.key==='container'&&f.type==='conflict'&&f.choice==='new')&&metaRecord.review.some(f=>f.key==='date'&&f.type==='fill'&&f.choice==='new'));
    await w.ZoteroPane.selectItems([meta.id]);await app.openMeta(w);await wait(500);
    ok('metadata review list rendered',!!w.document.querySelector('#research-tags-metadata-panel details.rt-review[open]')&&w.document.querySelectorAll('#research-tags-metadata-panel .rt-choice input[type=radio]').length>=2);
    app.metadata.setChoice(metaKey,'container','old');
    const appliedChoice=await app.metadata.applyReview([metaKey]);
    ok('metadata choice restores original value',appliedChoice.includes('写入')&&meta.getField('proceedingsTitle')==='Old Venue');
    ok('metadata batch recorded for undo',app.metadata.metaBatches.length>=1);
    const pick=app.metadata.meta.selectCandidate({title:'Guidelines for Human-AI Interaction',doi:''},[{record:{title:'A completely different database paper',doi:''},source:'x'}],{floor:0.7});
    ok('low similarity candidate rejected',pick.accepted===false);
    const undoItemMsg=await app.metadata.undoItem(metaKey);
    ok('metadata undo item restores snapshot',undoItemMsg.includes('还原')&&meta.getField('proceedingsTitle')==='Old Venue'&&!meta.getField('DOI'));
    app.metadata.resolve=async()=>{throw new Error('stub network failure')};
    const failed=await app.metadata.repair([meta.id],{force:true,classify:false});
    ok('metadata errors recorded',failed.errors===1&&app.metadata.errorReport().includes('stub network failure'));
    app.metadata.clearErrors();
    app.metadata.resolve=()=>new Promise(()=>{});
    app.metadata.itemTimeoutMs=400;
    const started=Date.now();
    const timedOut=await app.metadata.repair([meta.id],{force:true,classify:false});
    ok('metadata timeout frees the queue',timedOut.errors===1&&Date.now()-started<5000&&app.metadata.errorReport().includes('超时'));
    app.metadata.itemTimeoutMs=60000;app.metadata.clearErrors();app.metadata.resolve=originalResolve;
    // Capture screenshot externally while this state remains visible.
    await IOUtils.writeJSON(base+'smoke-results.json',{pass:true,results});
    await IOUtils.writeJSON(base+'smoke-stage.json',{stage:'ui-ready',itemIDs:[item.id,conf.id]});
  }catch(e){await IOUtils.writeJSON(base+'smoke-results.json',{pass:false,results,error:String(e),stack:e.stack});Zotero.logError(e);}
})();

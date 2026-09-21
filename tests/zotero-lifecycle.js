if (!Zotero.DataDirectory.dir.endsWith('/.dev/test-data')) throw new Error('Only run in the isolated .dev/test-data library');
(async()=>{
 const base=Zotero.DataDirectory.dir.replace(/test-data\/?$/, ''), results=[];
 const ok=(name,v)=>{results.push({name,ok:!!v});if(!v)throw new Error(name);};
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 try{
  if(Zotero.DataDirectory.dir!==base+'test-data')throw new Error('wrong data directory');
  let app=Zotero.ResearchTags,w=Zotero.getMainWindow();
  const {itemIDs}=await IOUtils.readJSON(base+'smoke-stage.json');const paper=await Zotero.Items.getAsync(itemIDs[0]);
  await w.ZoteroPane.selectItems([paper.id]);await app.open(w);
  const method=[...w.document.querySelectorAll('.rt-host button')].find(b=>b.textContent==='LLM');
  method.click();await wait(250);await app.tail;
  ok('real panel click saves tag',paper.hasTag('方法/LLM'));
  await app.run(()=>app.undo());ok('panel edit undo',!paper.hasTag('方法/LLM'));
  await app.run(()=>app.setLocked([paper.id],true));
  paper.setField('publicationTitle','IEEE Transactions on Computers');await paper.saveTx();await wait(2100);await app.tail;
  ok('manual lock preserves source result',app.records[app.itemKey(paper)].entryID==='journal-p17-2');
  await app.run(()=>app.setLocked([paper.id],false));await app.run(()=>app.classify([paper]));
  ok('unlock rematches changed venue',app.records[app.itemKey(paper)].entryID==='journal-p2-4');
  paper.setField('publicationTitle','Unknown journal');await paper.saveTx();await wait(2100);await app.tail;
  ok('unmatched change is marked stale',app.records[app.itemKey(paper)].status==='stale'&&paper.hasTag('CCF/A'));
  const manual=new Zotero.Item('conferencePaper');manual.setField('title','manual grade protection');manual.setField('proceedingsTitle','CCS');manual.addTag('#CCFB');await manual.saveTx();await wait(2100);await app.tail;
  ok('existing manual grade preserved',manual.hasTag('#CCFB')&&!manual.hasTag('CCF/A'));
  app.setSetting('autoCCF',false);
  const off=new Zotero.Item('conferencePaper');off.setField('title','automatic tagging disabled');off.setField('proceedingsTitle','NDSS');await off.saveTx();await wait(2100);await app.tail;
  ok('auto setting respected',!off.hasTag('CCF/A'));app.setSetting('autoCCF',true);
  const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');const addon=await AddonManager.getAddonByID('research-tags@natsuu.local');
  await addon.disable();await wait(350);
  ok('disable cleans UI',!w.document.getElementById('research-tags-button')&&!w.document.getElementById('research-tags-panel'));
  ok('disable clears runtime',!Zotero.ResearchTags);
  ok('disable retains native tags',paper.hasTag('CCF/A')&&manual.hasTag('#CCFB'));
  await addon.enable();await wait(500);app=Zotero.ResearchTags;
  ok('enable creates exactly one button',w.document.querySelectorAll('#research-tags-button').length===1);
  ok('provenance survives restart',app.records[app.itemKey(paper)].status==='stale');
  await IOUtils.writeJSON(base+'lifecycle-results.json',{pass:true,results});
  await w.ZoteroPane.selectItems(itemIDs);await app.open(w);
 }catch(e){await IOUtils.writeJSON(base+'lifecycle-results.json',{pass:false,results,error:String(e),stack:e.stack});}
})();

var app;
var scope;
async function startup({ rootURI }) {
  await Zotero.initializationPromise;
  scope = { Zotero, Services, ChromeUtils, IOUtils, PathUtils, Cc, Ci };
  for (const name of ['core.js', 'data.js', 'metadata.js', 'metadata-main.js', 'vocab-main.js', 'main.js']) {
    Services.scriptloader.loadSubScript(rootURI + name, scope);
  }
  app = new scope.ResearchTagsApp(rootURI);
  Zotero.ResearchTags = app;
  await app.start();
}
function onMainWindowLoad({ window }) { app?.attach(window); }
function onMainWindowUnload({ window }) { app?.detach(window); }
async function shutdown() {
  if (app) await app.stop();
  delete Zotero.ResearchTags;
  app = null; scope = null;
}
function install() {}
function uninstall() {}

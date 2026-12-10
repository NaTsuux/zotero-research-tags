import hashlib,json,subprocess,zipfile
from pathlib import Path
root=Path(__file__).resolve().parent.parent
package=json.loads((root/'package.json').read_text())
manifest=json.loads((root/'addon/manifest.json').read_text())
assert manifest['version']==package['version']
catalog=json.loads((root/'data/ccf/ccf-2026.json').read_text())
assert len(catalog['entries'])==681
aliases=json.loads((root/'data/ccf/aliases.json').read_text())
assert set(aliases)<={e['id'] for e in catalog['entries']}
bundle={'presets':json.loads((root/'config/tag-presets.json').read_text()),'catalog':catalog,'aliases':aliases}
files={str(p.relative_to(root/'addon')):p.read_bytes() for p in (root/'addon').rglob('*') if p.is_file() and not p.name.startswith('.')}
files['core.js']=(root/'src/core.js').read_bytes();files['main.js']=(root/'src/main.js').read_bytes()
files['metadata.js']=(root/'src/metadata.js').read_bytes();files['metadata-main.js']=(root/'src/metadata-main.js').read_bytes();files['vocab-main.js']=(root/'src/vocab-main.js').read_bytes()
files['data.js']=('var ResearchTagsData = '+json.dumps(bundle,ensure_ascii=False,separators=(',',':'))+';\n').encode()
# Dev-only test hook NEVER included in a release XPI.
assert not any('smoke' in name or '.dev' in name for name in files)
dist=root/'dist';dist.mkdir(exist_ok=True)
out=dist/f'zotero-research-tags-{package["version"]}.xpi'
with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:
    for name,data in sorted(files.items()):
        info=zipfile.ZipInfo(name,(2026,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;z.writestr(info,data)
with zipfile.ZipFile(out) as z:assert z.testzip() is None
(out.with_suffix('.xpi.sha256')).write_text(hashlib.sha256(out.read_bytes()).hexdigest()+'  '+out.name+'\n')
print(out, out.stat().st_size, 'bytes')

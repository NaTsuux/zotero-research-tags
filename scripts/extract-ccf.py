"""Development-only extraction. Requires PyMuPDF; never used by the plugin."""
import argparse, collections, hashlib, json, re
from pathlib import Path
import pymupdf

def clean(s): return re.sub(r'\s+', ' ', s or '').strip()

def extract(source):
    doc=pymupdf.open(source); entries=[]; excluded=[]; section=None; rank=None; kind=None; last_number=0
    for page_number,page in enumerate(doc,1):
        text=page.get_text()
        if page_number==1: continue
        heading='推荐国际学术期刊' in text or '推荐国际学术会议' in text
        if heading:
            kind='journal' if '推荐国际学术期刊' in text else 'conference'
            # Category header may appear after the table in the PDF text order.
            categories=re.findall(r'[（(]([\u4e00-\u9fff][\u4e00-\u9fff/]+)[）)]',text)
            assert categories, (page_number,'missing category')
            section=categories[0]
        m=re.search(r'[一二三]、\s*([ABC])\s*类',text)
        if m: rank=m[1];last_number=0
        tables=page.find_tables().tables
        assert tables,(page_number,'no table')
        for table in tables:
            for cells,row in zip(table.rows,table.extract()):
                if not row[0] or not re.fullmatch(r'\d+',row[0].strip()):continue
                number=int(row[0]);assert number==last_number+1,(page_number,number,last_number);last_number=number
                assert len(row)==5 and row[2] and section and rank and kind
                acronym=clean(row[1]);name=clean(row[2]);aliases=[]
                if '（原' in acronym:
                    acronym,old=acronym.split('（原');aliases.append(old.rstrip('）'))
                corrections={'CCF- THPC':'CCF-THPC','SIG- METRICS':'SIGMETRICS','JCOMPLEXI TY':'JCOMPLEXITY','INTER- SPEECH':'INTERSPEECH','CODES+ ISSS':'CODES+ISSS'}
                acronym=corrections.get(acronym,acronym)
                record={'id':f'{kind}-p{page_number}-{number}','kind':kind,'category':section,'rank':rank,'acronym':acronym,'name':name,'aliases':aliases,'page':page_number,'sourceURL':clean(row[4])}
                # PDF page 49 row 12 is explicitly struck out, visually verified.
                if page_number==49 and number==12:
                    assert acronym=='ICVRV';excluded.append({**record,'reason':'PDF 删除线，已逐页图像核对'});continue
                entries.append(record)
    assert len(entries)==681 and len(excluded)==1
    return {'schemaVersion':1,'version':'2026-03','title':'中国计算机学会推荐国际学术会议和期刊目录（2026年）','sourceFile':Path(source).name,'sourceSHA256':hashlib.sha256(Path(source).read_bytes()).hexdigest(),'sourceType':'user-provided-local-pdf','pageCount':len(doc),'notes':['目录版本按用户指定本地 PDF；未宣称已在线核验官方发布状态。','部分 PDF 中的 DBLP 链接疑似错位；保留作来源记录，不用于等级匹配。','按当前目录版本标记载体，不推断发表年份时的历史等级。'],'excluded':excluded,'entries':entries}

if __name__=='__main__':
    a=argparse.ArgumentParser();a.add_argument('pdf');a.add_argument('output');args=a.parse_args()
    data=extract(args.pdf);Path(args.output).write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
    print(len(data['entries']),'entries',dict(collections.Counter(e['rank'] for e in data['entries'])))

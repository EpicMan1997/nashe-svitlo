"""Read-only aggregate audit of historical PowerOcean measurements.
Deploys a temporary authenticated aggregate-only route, then restores exact code.
No telemetry values, source, binding values, identifiers or tokens in logs.
"""
import os,json,re,hashlib,uuid,secrets,urllib.request,urllib.error,email,email.policy,time,subprocess,tempfile
from pathlib import Path
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None
opener=urllib.request.build_opener(NoRedirect)
root='https://api.cloudflare.com/client/v4/accounts/'+os.environ['CF_ACCOUNT']+'/workers/scripts/nashe-svitlo-ecoflow'
headers={'Authorization':'Bearer '+os.environ['CF_TOKEN']}
host='https://nashe-svitlo-ecoflow.ssolovko.workers.dev'
def download():
    with opener.open(urllib.request.Request(root+'/content/v2',headers=headers),timeout=20) as r:
        typ=r.headers['Content-Type'];raw=r.read(5000000);main=r.headers.get('CF-WORKER-MAIN-MODULE-PART')
    return decode_content(typ,raw,main)

def decode_content(typ,raw,main=None,*,restore=False):
    msg=email.message_from_bytes(('Content-Type: '+typ+'\r\nMIME-Version: 1.0\r\n\r\n').encode()+raw,policy=email.policy.default)
    modules={}
    for p in (list(msg.iter_parts()) if msg.is_multipart() else [msg]):
        data=p.get_payload(decode=True)
        name=p.get_param('name',header='content-disposition') or p.get_filename() or main or 'worker.mjs'
        kind=p.get_content_type()
        # Cloudflare can return JSON metadata and source maps as separate parts.
        if kind=='application/json' and name=='metadata':
            meta=json.loads(data);main=main or meta.get('main_module');continue
        if not re.fullmatch(r'[a-zA-Z0-9_./-]{1,200}',name):raise RuntimeError('invalid_module_name')
        if name in modules:raise RuntimeError('duplicate_module')
        if not data:raise RuntimeError('empty_module')
        modules[name]=(kind,data)
    mains=[k for k,(typ,v) in modules.items() if 'javascript' in typ]
    if restore:
        if main not in mains or not msg.is_multipart() or msg.defects:raise RuntimeError('invalid_restore_payload')
        return main,modules
    if len(mains)>1:mains=[k for k in mains if b'/actual-tick' in modules[k][1] and b'/actual-generator' in modules[k][1]]
    if len(mains)!=1:raise RuntimeError('main_not_identified')
    main=mains[0]
    print('AUDIT_MODULES count='+str(len(modules))+' types='+','.join(t for t,d in modules.values())+' main_is_js='+str(main.endswith(('.mjs','.js'))))
    return main,modules
def fingerprint(modules):return {k:hashlib.sha256(v[1]).hexdigest() for k,v in modules.items()}
def encode_content(main,modules):
    boundary='ns-'+uuid.uuid4().hex
    chunks=[('--'+boundary+'\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n'+json.dumps({'main_module':main})+'\r\n').encode()]
    for k,(typ,data) in modules.items():
        if typ=='application/source-map':continue
        if k==main or k.endswith(('.mjs','.js')):typ='application/javascript+module'
        elif k.endswith('.map'):typ='application/source-map'
        chunks.extend([('--'+boundary+'\r\nContent-Disposition: form-data; name="'+k+'"; filename="'+k+'"\r\nContent-Type: '+typ+'\r\n\r\n').encode(),data,b'\r\n'])
    chunks.append(('--'+boundary+'--\r\n').encode())
    return 'multipart/form-data; boundary='+boundary,b''.join(chunks)

def put(main,modules):
    typ,body=encode_content(main,modules)
    try:
        with opener.open(urllib.request.Request(root+'/content',data=body,method='PUT',headers={**headers,'Content-Type':typ}),timeout=35) as r:
            if json.loads(r.read(1000000)).get('success') is not True:raise RuntimeError('upload_failed')
    except urllib.error.HTTPError as e:
        try:
            errors=json.loads(e.read(1000000)).get('errors',[])
            print('DEC11_UPLOAD_CODES '+json.dumps([x.get('code') for x in errors if type(x.get('code')) is int]))
            msg=' '.join(str(x.get('message','')).lower() for x in errors)
            print('DEC11_UPLOAD_REASON '+','.join(k for k in ('no such module','main_module','source map','source-map','syntaxerror','referenceerror','duplicate','unexpected token','invalid module','durable object','module not found','missing','not defined','cannot resolve','import','multipart','module name') if k in msg))
        except Exception:pass
        raise
def main():
    name,original=download()
    typ,raw=original[name];source=raw.decode()
    nonce=secrets.token_hex(32)
    internal="""if(new URL(request.url).pathname==='/po-dec11-internal'){
      const rows=[...(await this.state.storage.get('po-raw-v1:2026-12-10')??[]),...(await this.state.storage.get('po-raw-v1:2026-12-11')??[])].sort((a,b)=>a[0]-b[0]);
      const old=await this.state.storage.get('actual-v1'),start=Date.parse('2026-12-10T22:00:00Z');
      const windows=[['before',300,368],['outage',368,536],['after',536,660]];
      const classified=CLASSIFY(rows,Date.now());
      const finite=v=>typeof v==='number'&&Number.isFinite(v),result={};
      for(const [label,a,b] of windows){
       const z={samples:0,gridPositive:0,gridZero:0,gridNegative:0,gridMissing:0,loadPositive:0,batteryPositive:0,batteryNegative:0,batteryZero:0,batteryMissing:0,netPositive:0,netNegative:0,netZero:0,netMissing:0,socPresent:0,socDrops:0,socRises:0,storedRed:0,storedGreen:0,storedUnknown:0,uniquePower:0,consecutiveSame:0,gridCandidateRed:0,gridCandidateGreen:0,gridCandidateUnknown:0};
       const vectors=new Set();let last=null,lastSoc=null;
       for(const row of rows){
        if(!Array.isArray(row)||row.length!==6)continue;
        const [at,g,h,s,w,soc]=row;
        if(!finite(at)||at<start+a*60000||at>=start+b*60000)continue;
        z.samples++;const sig=JSON.stringify([g,h,s,w]);vectors.add(sig);if(sig===last)z.consecutiveSame++;last=sig;
        z[finite(g)?g>10?'gridPositive':g< -10?'gridNegative':'gridZero':'gridMissing']++;
        if(finite(h)&&h>25)z.loadPositive++;
        z[finite(w)?w>2?'batteryPositive':w< -2?'batteryNegative':'batteryZero':'batteryMissing']++;
        const net=finite(g)&&finite(h)&&finite(s)?g+s-h:null;
        z[finite(net)?net>25?'netPositive':net< -25?'netNegative':'netZero':'netMissing']++;
        if(finite(soc)){z.socPresent++;if(lastSoc!==null){if(soc<lastSoc-.1)z.socDrops++;if(soc>lastSoc+.1)z.socRises++;}lastSoc=soc;}
        z[finite(g)&&g>10?'gridCandidateGreen':finite(g)&&Math.abs(g)<=10&&finite(h)&&h>25&&finite(s)&&s<=10?'gridCandidateRed':'gridCandidateUnknown']++;
       }
       z.uniquePower=vectors.size;
       z.newGreen=0;z.newRed=0;z.newUnknown=0;
       for(const r of classified)if(r.at>=start+a*60000&&r.at<start+b*60000)z[r.mode==='1'?'newGreen':r.mode==='2'?'newRed':'newUnknown']++;
       for(let m=a;m<b;m++){
        const t=new Date(start+m*60000),v=old?.locations?.home?.days?.[t.toISOString().slice(0,10)]?.[t.getUTCHours()*60+t.getUTCMinutes()];
        z[v==='1'||v==='4'?'storedGreen':v==='2'||v==='5'?'storedRed':'storedUnknown']++;
       }
       result[label]=z;
      }
      return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
    }
    """
    # Test the exact classifier from the repository against the retained history.
    candidate=Path('cloudflare/ecoflow/actual.mjs').read_text()
    flow=candidate[candidate.index('export function powerOceanFlow('):candidate.index('export function dp3AtDischargeLimit(')].replace('export ','')
    evidence=candidate[candidate.index('export const PO_EVIDENCE_VERSION='):candidate.index('export function recoverHomeDec11Bot(')].replace('export ','')
    fn='(()=>{const MIN=60000,GAP=4*MIN;const finite=v=>typeof v==="number"&&Number.isFinite(v);'+flow+evidence+';return classifyPowerOceanSamples;})()'
    internal=internal.replace('CLASSIFY(rows,Date.now())','('+fn+')(rows,Date.now())')
    # Restrict both injected routes to an exact, unique method body.
    a=re.search(r'async\s+fetch\s*\(\s*request\s*\)\s*\{',source)
    b=re.search(r'async\s+fetch\s*\(\s*request\s*,\s*env\s*\)\s*\{',source)
    if not a or not b:
        print('DEC11_ANCHORS internal='+str(bool(a))+' edge='+str(bool(b)))
        raise RuntimeError('fetch_anchor_missing')
    outer="""if(new URL(request.url).pathname==='/po-dec11'){
      if(request.method!=='GET'||request.headers.get('Authorization')!=='Bearer '+TOKEN)return new Response(null,{status:401});
      return env.TELEMETRY.get(env.TELEMETRY.idFromName('global-v1')).fetch('https://internal/po-dec11-internal');
    }
    """.replace('TOKEN',json.dumps(nonce))
    for pos,addition in sorted([(a.end(),internal),(b.end(),outer)],reverse=True):source=source[:pos]+addition+source[pos:]
    with tempfile.TemporaryDirectory() as tmp:
        path=Path(tmp)/'worker.mjs'
        for label,code in [('original',raw.decode()),('patched',source)]:
            path.write_text(code)
            check=subprocess.run(['node','--check',str(path)],capture_output=True)
            if check.returncode:
                err=check.stderr.decode(errors='replace')
                line=re.search(r'worker\.mjs:(\d+)',err)
                kind=next((k for k in ('Unexpected token','Unexpected identifier','Unexpected end','Identifier','Cannot use import','Missing initializer','Invalid or unexpected token') if k in err),'other')
                print('DEC11_SYNTAX '+label+' line='+(line.group(1) if line else 'unknown')+' kind='+kind)
                raise RuntimeError(label+'_syntax_invalid')
    patched={**original,name:(typ,source.encode())}
    if fingerprint(download()[1])!=fingerprint(original):raise RuntimeError('concurrent_change')
    # The production bundle is self-contained; source-map parts are not executable modules.
    original={k:v for k,v in original.items() if v[0]!='application/source-map'}
    patched={k:v for k,v in patched.items() if v[0]!='application/source-map'}
    put(name,patched)
    try:
        for _ in range(6):
            time.sleep(2)
            try:
                with opener.open(urllib.request.Request(host+'/po-dec11',headers={'Authorization':'Bearer '+nonce,'Cache-Control':'no-store','Origin':'https://epicman1997.github.io','User-Agent':'NasheSvitloDiagnostics/1.0'}),timeout=12) as r:result=json.loads(r.read(50000))
                if set(result)=={'before','outage','after'}:break
                print('DEC11_PROBE unexpected_shape')
            except urllib.error.HTTPError as e:print('DEC11_PROBE http='+str(e.code))
            except Exception as e:print('DEC11_PROBE '+type(e).__name__)
        else:raise RuntimeError('audit_unavailable')
        print('DEC11_CALIBRATION '+json.dumps(result,sort_keys=True))
    finally:
        if fingerprint({k:v for k,v in download()[1].items() if v[0]!='application/source-map'})==fingerprint(patched):
            put(name,original)
            print('DEC11_AUDIT_RESTORED')
        else:raise RuntimeError('concurrent_or_unverified_source')
if __name__=='__main__':
    try:main()
    except Exception as e:
        print('DEC11_AUDIT_FAILED '+type(e).__name__+(' http='+str(e.code) if isinstance(e,urllib.error.HTTPError) else ' '+str(e) if isinstance(e,RuntimeError) else ''))
        raise SystemExit(1)

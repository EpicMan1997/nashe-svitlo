"""One-off protected, aggregate calibration of stored PowerOcean samples.
Temporarily add a read-only route to the existing module; restore exact content.
No raw readings, credentials, source, or sample timestamps are printed.
"""
import os,json,re,hashlib,uuid,secrets,urllib.request,urllib.error,email,email.policy,time
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None
opener=urllib.request.build_opener(NoRedirect)
root='https://api.cloudflare.com/client/v4/accounts/'+os.environ['CF_ACCOUNT']+'/workers/scripts/nashe-svitlo-ecoflow'
headers={'Authorization':'Bearer '+os.environ['CF_TOKEN']}
host='https://nashe-svitlo-ecoflow.ssolovko.workers.dev'
def download():
    with opener.open(urllib.request.Request(root+'/content/v2',headers=headers),timeout=25) as r:
        typ=r.headers['Content-Type'];raw=r.read(4000000);main=r.headers.get('CF-WORKER-MAIN-MODULE-PART')
    msg=email.message_from_bytes(('Content-Type: '+typ+'\r\nMIME-Version: 1.0\r\n\r\n').encode()+raw,policy=email.policy.default)
    parts=list(msg.iter_parts()) if msg.is_multipart() else [msg]
    modules={}
    for p in parts:
        name=p.get_filename() or p.get_param('name',header='content-disposition') or main or 'worker.mjs'
        if not re.fullmatch(r'[a-zA-Z0-9_./-]{1,160}',name) or 'javascript' not in p.get_content_type():raise RuntimeError('unexpected module')
        modules[name]=(p.get_content_type(),p.get_payload(decode=True))
    main=main or next((k for k,(_,v) in modules.items() if b"async fetch(request,env)" in v or b"class TelemetryGate" in v),None)
    if main not in modules:raise RuntimeError('main unknown')
    return main,modules
def fingerprint(modules):return {k:hashlib.sha256(v[1]).hexdigest() for k,v in modules.items()}
def put(main,modules):
    boundary='ns-'+uuid.uuid4().hex
    chunks=[('--'+boundary+'\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n'+json.dumps({'main_module':main})+'\r\n').encode()]
    for k,(typ,data) in modules.items():
        chunks.extend([('--'+boundary+'\r\nContent-Disposition: form-data; name="'+k+'"; filename="'+k+'"\r\nContent-Type: '+typ+'\r\n\r\n').encode(),data,b'\r\n'])
    chunks.append(('--'+boundary+'--\r\n').encode())
    with opener.open(urllib.request.Request(root+'/content',data=b''.join(chunks),method='PUT',headers={**headers,'Content-Type':'multipart/form-data; boundary='+boundary}),timeout=45) as r:
        if json.loads(r.read(1000000)).get('success') is not True:raise RuntimeError('upload failed')
def replace_once(s,a,b):
    if s.count(a)!=1:
        print('PO_AUDIT_ANCHOR '+('internal' if 'actual-tick' in a else 'edge')+' count='+str(s.count(a)))
        raise RuntimeError('anchor missing')
    return s.replace(a,b,1)
def main():
    name,original=download()
    typ,raw=original[name];source=raw.decode()
    print('PO_AUDIT_MODULE count='+str(len(original))+' bytes='+str(len(raw))+' bundled='+str('function powerOceanFlow' in source))
    nonce=secrets.token_hex(32)
    # Internal-only route, protected at the public edge by a one-use random token.
    internal="""if(path==='/po-calibration-internal'){
      const day='2026-12-08',prev='2026-12-07';
      const rows=[...(await this.state.storage.get('po-raw-v1:'+prev)??[]),...(await this.state.storage.get('po-raw-v1:'+day)??[])];
      const state=await this.state.storage.get('actual-v1');
      const windows=[['off1',378,500],['on1',500,816],['off2',816,1031],['on2',1031,1258]];
      const origin=Date.parse('2026-12-07T22:00:00Z');
      const counts={};
      const numeric=v=>typeof v==='number'&&Number.isFinite(v);
      for(const [label,a,b] of windows){
       const out={minutes:b-a,samples:0,grid_zero:0,grid_positive:0,grid_negative:0,grid_missing:0,battery_negative:0,battery_positive:0,battery_zero:0,battery_missing:0,balance_negative:0,balance_positive:0,balance_zero:0,balance_missing:0,load_positive:0,soc_present:0,old_red:0,old_green:0,old_unknown:0,old_owner:0,stored_red:0,stored_green:0,stored_unknown:0,near_charge_500:0,grid_zero_load:0,grid_positive_load:0,soc_falls:0,soc_rises:0,soc_flat:0};
       let lastSoc=null;
       for(const [at,g,h,s,w,soc] of rows){
        if(!numeric(at)||at<origin+a*60000||at>=origin+b*60000)continue;
        out.samples++;
        out[numeric(g)?g>10?'grid_positive':g< -10?'grid_negative':'grid_zero':'grid_missing']++;
        out[numeric(w)?w>2?'battery_positive':w< -2?'battery_negative':'battery_zero':'battery_missing']++;
        const net=numeric(g)&&numeric(h)&&numeric(s)?g+s-h:null;
        out[numeric(net)?net>25?'balance_positive':net< -25?'balance_negative':'balance_zero':'balance_missing']++;
        if(numeric(h)&&h>25){out.load_positive++;if(numeric(g)&&Math.abs(g)<=10)out.grid_zero_load++;if(numeric(g)&&g>10)out.grid_positive_load++;}
        if(numeric(net)&&net>=350&&net<=650)out.near_charge_500++;
        if(numeric(soc)){out.soc_present++;if(lastSoc!==null)out[soc<lastSoc-.1?'soc_falls':soc>lastSoc+.1?'soc_rises':'soc_flat']++;lastSoc=soc;}
        const flow=inferSupply('home:po',{gridW:g,homeW:h,solarW:s,batteryW:w,socPercent:soc});
        out[flow==='2'?'old_red':flow==='1'?'old_green':'old_unknown']++;
       }
       for(let m=a;m<b;m++){
        const t=new Date(origin+m*60000),v=state?.locations?.home?.days?.[t.toISOString().slice(0,10)]?.[t.getUTCHours()*60+t.getUTCMinutes()];
        out[v==='2'||v==='5'?'stored_red':v==='1'||v==='4'?'stored_green':'stored_unknown']++;
        if(v==='4'||v==='5')out.old_owner++;
       }
       counts[label]=out;
      }
      return json({version:SUPPLY_INFERENCE_VERSION,counts});
    }
    """
    # inferSupply is exported by actual.mjs, not imported by the gateway;
    # use its existing powerOceanFlow helper for equivalent legacy classification.
    internal=internal.replace("const flow=inferSupply('home:po',{gridW:g,homeW:h,solarW:s,batteryW:w,socPercent:soc});","const mode=powerOceanFlow({gridW:g,homeW:h,solarW:s,batteryW:w,socPercent:soc}).state;const flow=mode==='discharging'?'2':mode==='charging'||mode==='holding'?'1':null;")
    source=replace_once(source,"if(path==='/actual-tick'){",internal+"if(path==='/actual-tick'){")
    outer="""if(url.pathname==='/po-calibration'){
      if(request.method!=='GET'||request.headers.get('Authorization')!=='Bearer '+TOKEN)return json({error:'unauthorized'},401);
      const stub=env.TELEMETRY.get(env.TELEMETRY.idFromName('global-v1'));
      return stub.fetch('https://internal/po-calibration-internal');
    }
    """.replace('TOKEN',json.dumps(nonce))
    source=replace_once(source,"const protectedRead=['/snapshot','/actual'].includes(url.pathname)",outer+"const protectedRead=['/snapshot','/actual'].includes(url.pathname)")
    patched={**original,name:(typ,source.encode())}
    if fingerprint(download()[1])!=fingerprint(original):raise RuntimeError('concurrent change')
    put(name,patched)
    try:
        for _ in range(6):
            time.sleep(2)
            if fingerprint(download()[1])==fingerprint(patched):break
        else:raise RuntimeError('deployment verification')
        for _ in range(4):
            try:
                with opener.open(urllib.request.Request(host+'/po-calibration',headers={'Authorization':'Bearer '+nonce,'Cache-Control':'no-cache','User-Agent':'NasheSvitloDiagnostics/1.0'}),timeout=15) as r:result=json.loads(r.read(50000))
                if 'counts' in result:break
            except Exception:time.sleep(2)
        else:raise RuntimeError('audit unavailable')
        print('PO_CALIBRATION '+json.dumps(result,sort_keys=True))
    finally:
        if fingerprint(download()[1])==fingerprint(patched):
            put(name,original)
            print('PO_AUDIT_RESTORED')
        else:raise RuntimeError('concurrent change; no rollback')
if __name__=='__main__':
    try:main()
    except Exception as e:
        print('PO_AUDIT_FAILED '+type(e).__name__+(' http='+str(e.code) if isinstance(e,urllib.error.HTTPError) else ' '+str(e) if isinstance(e,RuntimeError) else ''))
        raise SystemExit(1)

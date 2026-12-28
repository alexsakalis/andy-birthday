import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {story,slots} from './experience.mjs';

// This adapter uses only a publishable key and per-user Auth JWTs. No privileged key.
export const projectUrl='https://nohggqcbhwgiocgbdmii.supabase.co';
export const publishableKey='sb_publishable_TXlNkeDeDHR0YW1Ujrqx-w_JaJPvtj7';
export const bookId='anndrea-birthday';
const internalRecipient=(process.env.ANDY_RECIPIENT_EMAIL||'').trim().toLowerCase();
const expectedAdmin=(process.env.ANDY_ADMIN_EMAIL||'').trim().toLowerCase();
const accessName='andy_v25_access',refreshName='andy_v25_refresh',deviceName='andy_v27_device';
const files=new Map([
 ['/', ['index.html','text/html; charset=utf-8']],['/sw.js',['sw.js','text/javascript; charset=utf-8']],
 ['/offline.html',['offline.html','text/html; charset=utf-8']],['/icon.svg',['icon.svg','image/svg+xml']],
 ...[180,192,512].map(n=>[`/icon-${n}.png`,[`icon-${n}.png`,'image/png']])
].map(([path,[filename,mime]])=>[path,{bytes:readFileSync(new URL(filename,import.meta.url)),mime}]));
const manifest={name:'Andy Birthday',short_name:'Andy',id:'/',start_url:'/',scope:'/',display:'standalone',background_color:'#fbf6ef',theme_color:'#b45164',icons:[192,512].map(n=>({src:`/icon-${n}.png`,sizes:`${n}x${n}`,type:'image/png'}))};
function fail(status,message){throw Object.assign(new Error(message),{status});}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cookieValue=(raw,name)=>{const x=String(raw||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='));const v=x?.slice(name.length+1);return v&&v.length<7000&&/^[A-Za-z0-9_.-]+$/.test(v)?v:null;};
const now=()=>new Date().toISOString();
const dateOnly=(v)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const dateInToronto=(v)=>v?new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(v)):null;
const addDays=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
// Toronto calendar date -> exact instant, including daylight-saving changes.
function localInstant(d,hour=0){if(!dateOnly(d))fail(400,'Invalid date');const target=Date.parse(`${d}T${String(hour).padStart(2,'0')}:00:00Z`);let t=target;for(let i=0;i<3;i++){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(t)).map(p=>[p.type,p.value]));const asUtc=Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);t+=target-asUtc;}return new Date(t).toISOString();}
function stringField(v,max,required=true){if(typeof v!=='string'||v.length>max||(required&&!v.trim()))fail(400,'Invalid text field');return v.trim();}
function passwordField(v){if(typeof v!=='string'||!v.length||v.length>128)fail(400,'Invalid password');return v;}
function loginEmail(v){if(!internalRecipient||!expectedAdmin||internalRecipient===expectedAdmin)fail(503,'Sign in is temporarily unavailable.');const s=typeof v==='string'?v.trim().toLowerCase():'';if(s==='anndrea')return internalRecipient;if(s===expectedAdmin)return expectedAdmin;fail(401,'Invalid login');}
function titleOf(r){return r.coupon_snapshot?.title||'Custom wish';}
const mediaBucket='andy-private-media';
const mediaIdOk=id=>typeof id==='string'&&/^(photo-[1-6]|music)$/.test(id);
const photoTypes=['image/jpeg','image/png','image/webp'];
const validMime=(id,mime)=>id==='music'?mime==='audio/mpeg':photoTypes.includes(mime);
function mediaBytes(id,mime,data){
 if(!mediaIdOk(id)||!validMime(id,mime)||typeof data!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(data)||data.length%4!==0)fail(400,'Unsupported media file');
 const bytes=Buffer.from(data,'base64'),limit=(id==='music'?15:5)*1024*1024;
 if(!bytes.length||bytes.length>limit)fail(413,'Media file exceeds the size limit');
 const match=mime==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):mime==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:mime==='image/webp'?bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP':bytes.subarray(0,3).toString()==='ID3'||(bytes[0]===255&&(bytes[1]&224)===224);
 if(!match)fail(400,'File content does not match the selected media type');return bytes;
}
export function view(s,media=[],push=null,uploadLimit=15){
 if(!s||!['admin','recipient'].includes(s.role))fail(403,'This account is not a member of the private book.');
 const requests=(s.requests||[]).map(r=>({...r,title:titleOf(r),note:r.note||'',status:r.status||'imported',created_at:r.redeemed_at,planned_at:dateInToronto(r.planned_at)}));
 const reqs=new Map(requests.map(r=>[r.id,r]));
 const byId=new Map((Array.isArray(media)?media:[]).filter(m=>mediaIdOk(m.id)&&validMime(m.id,m.mime)).map(m=>[m.id,m]));
 return {version:'2.8',role:s.role,delivery:{emailConfigured:false,pushConfigured:!!push?.publicKey,subscribed:!!push?.subscribed,publicKey:push?.publicKey||null,jobs:push?.jobs||[],unavailable:!!push?.unavailable},uploadLimit,mediaEnabled:true,unlocked:!!s.secret_discovered,giftOpened:!!s.welcome_opened,story:s.experience?.story||story,photos:(Array.isArray(s.experience?.slots)?s.experience.slots:slots).map(x=>{const m=byId.get(x.id);return {...x,...(m||{}),caption:m?.caption||x.caption,available:!!m}}),music:byId.get('music')||null,
 coupons:(s.coupons||[]).map(c=>({...c.definition,id:c.id,maxRedemptions:c.max_uses,remaining:Number(c.remaining_uses),hidden:!!c.hidden,archived:!!c.archived,requiresSecret:!!c.secret,requiresWish:!!c.requires_wish,sortOrder:c.sort_order||0,expiresOn:c.expires_at?addDays(dateInToronto(c.expires_at),-1):null,expired:!!c.expires_at&&Date.parse(c.expires_at)<=Date.now()})),requests,events:s.events||[],audit:s.audit||[],notifications:(s.notifications||[]).map(n=>({...n,message:`${reqs.get(n.request_id)?.title||'Coupon book'} — ${n.event_type==='redeemed'?'new redemption':n.event_type==='wish_submitted'?'new wish':n.event_type}`}))};
}
export function translateCommand(b,s){
 if(!b||typeof b.action!=='string'||!UUID.test(b.key||''))fail(400,'Invalid command');
 let action=b.action,payload={};
 switch(action){
  case 'top_up':{if(s.role!=='admin')fail(403,'Administrator required');const id=stringField(b.couponId,100);if(!Number.isInteger(b.amount)||b.amount<1||b.amount>100)fail(400,'Choose a whole number of uses from 1 to 100');payload={coupon_id:id,amount:b.amount};break;}
  case 'redeem':payload={coupon_id:stringField(b.couponId,100),note:stringField(b.note??'',2000,false)};break;
  case 'wish':payload={note:stringField(b.note,2000)};break;
  case 'status':if(!UUID.test(b.id||''))fail(400,'Invalid request');action=b.status==='cancelled'&&s.role==='recipient'?'cancel':'set_status';payload={request_id:b.id};if(action==='set_status'){if(!['acknowledged','planned','completed','cancelled'].includes(b.status))fail(400,'Invalid status');payload.status=b.status;if(b.planned!==undefined)payload.planned_at=b.planned?localInstant(b.planned,12):null;}break;
  case 'read':action='read_notifications';if(b.id&&!UUID.test(b.id))fail(400,'Invalid notification');payload=b.id?{notification_id:b.id}:{all:true};break;
  case 'unlock':case 'open_gift':payload=action==='unlock'?{secret_discovered:true}:{welcome_opened:true};action='preferences';break;
  case 'reorder':if(s.role!=='admin')fail(403,'Administrator required');if(!Array.isArray(b.ids)||b.ids.length>1000||b.ids.some(v=>typeof v!=='string'||v.length>100))fail(400,'Invalid order');payload={ids:b.ids};break;
  case 'coupon':case 'save_coupon':{
    if(s.role!=='admin')fail(403,'Administrator required');const old=s.coupons.find(c=>c.id===(b.id||`coupon-${b.key}`))||null;if(b.id&&!old)fail(404,'Coupon not found');
    const id=old?.id||`coupon-${b.key}`,def=old?.definition||{};
    if(!Number.isInteger(b.max)||b.max<1||b.max>100||typeof b.archived!=='boolean')fail(400,'Invalid coupon settings');
    const isEdit=action==='save_coupon';if(!isEdit&&!old)fail(400,'Coupon not found');
    if(isEdit&&['hidden','requiresSecret','requiresWish'].some(k=>typeof b[k]!=='boolean'))fail(400,'Invalid coupon settings');
    const num=def.couponNumber||String(Math.max(0,...s.coupons.map(c=>Number(c.definition?.couponNumber)||0))+1).padStart(3,'0');
    if(isEdit&&b.expiresOn&&!dateOnly(b.expiresOn))fail(400,'Invalid expiry');
    const definition=isEdit?{...def,id,couponNumber:num,title:stringField(b.title,100),description:stringField(b.description,1500),category:stringField(b.category,40),icon:stringField(b.icon,30),finePrint:stringField(b.finePrint??'',500,false),variant:def.variant||'hearts',indicatorStyle:def.indicatorStyle||'hearts'}:def;
    const normalized={...definition,id,maxRedemptions:b.max,requiresSecret:isEdit?b.requiresSecret:!!old.secret,requiresWish:isEdit?b.requiresWish:!!old.requires_wish};
    payload={coupon_id:id,definition:normalized,max_uses:b.max,sort_order:old?.sort_order??(Math.max(0,...s.coupons.map(c=>c.sort_order||0))+1),archived:b.archived,hidden:isEdit?b.hidden:!!old.hidden,secret:isEdit?b.requiresSecret:!!old.secret,requires_wish:isEdit?b.requiresWish:!!old.requires_wish,expires_at:isEdit?(b.expiresOn?localInstant(addDays(b.expiresOn,1)):null):old.expires_at};
    action='save_coupon';break;}
  default:fail(400,'Unsupported command');
 }
 return {p_book:bookId,p_key:b.key,p_action:action,p_payload:payload};
}
export function createHandler({origin,fetchImpl=fetch,url=projectUrl,key=publishableKey,hosted=false}={}){
 const canonical=new URL(origin);if(canonical.origin!==origin||!(canonical.protocol==='https:'||canonical.hostname==='127.0.0.1'&&canonical.protocol==='http:'))throw Error('Use an explicit HTTPS or loopback origin.');
 const secure=canonical.protocol==='https:'?'; Secure':'';
 const cookie=(name,val,age)=>`${name}=${val}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
 const appendCookie=(res,c)=>{const old=res.getHeader('Set-Cookie');res.setHeader('Set-Cookie',[...(Array.isArray(old)?old:old?[old]:[]),c]);};
 const clear=res=>res.setHeader('Set-Cookie',[cookie(accessName,'',0),cookie(refreshName,'',0),cookie(deviceName,'',0)]);
 const getDevice=req=>{const d=cookieValue(req.headers.cookie,deviceName);return UUID.test(d||'')?d:null;};
 const ensureDevice=(req,res)=>{const existing=getDevice(req);if(existing)return existing;const d=randomUUID();appendCookie(res,cookie(deviceName,d,31536000));return d;};
 const set=(res,s)=>{if(!s.access_token||!s.refresh_token)fail(503,'Authentication response incomplete');res.setHeader('Set-Cookie',[cookie(accessName,s.access_token,Math.max(1,Math.min(Number(s.expires_in)||3600,3600))),cookie(refreshName,s.refresh_token,604800)]);};
 async function upstream(path,{method='GET',body,token}={}){
  let res;try{res=await fetchImpl(url+path,{method,headers:{apikey:key,...(token?{Authorization:`Bearer ${token}`}:{}) ,...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(12000)});}catch{fail(503,'Could not connect. Please retry.');}
  const raw=await res.text();let data;try{data=raw?JSON.parse(raw):null;}catch{fail(503,'Unexpected response. Please try again.');}
  if(!res.ok){const code=data?.code||data?.error_code;if(res.status===401)fail(401,'Sign in again');if(res.status===403||code==='42501')fail(403,'Access denied');if(res.status===429)fail(429,'Too many requests. Try again shortly.');if(res.status>=500)fail(503,'Could not save right now. Retry the same action.');if(path.startsWith('/auth/v1/token'))fail(401,'Invalid login or expired session');if(code==='22023'||code==='22P02'||code==='23514')fail(400,'The requested change is not available or is invalid.');fail(400,'That change could not be saved.');}
  return data;
 }
 async function storage(path,token,{method='GET',body,headers={}}={}){
   let response;try{response=await fetchImpl(url+'/storage/v1/object/'+path,{method,headers:{apikey:key,Authorization:`Bearer ${token}`,...headers},...(body!==undefined?{body}:{}),redirect:'error',signal:AbortSignal.timeout(45000)});}catch{fail(503,'Private storage is unavailable. Try again.');}
   if(!response.ok){if(response.status===401)fail(401,'Sign in again');if(response.status===403)fail(403,'Media access denied');if(response.status===404||response.status===400&&method==='GET')fail(404,'Media not found');if(response.status===413)fail(413,'Media file is too large');if(response.status>=500)fail(503,'Private storage is unavailable. Try again.');fail(400,'Media operation was rejected.');}return response;
 }
 const rpc=(name,body,token)=>upstream('/rest/v1/rpc/'+name,{method:'POST',body,token});
 const listMedia=token=>rpc('andy_v2_media',{},token);
 const snapshot=token=>rpc('andy_v2_snapshot',{p_book:bookId},token);
 const pushRpc=(action,device,token,subscription=null)=>rpc('andy_push_user',{p_action:action,p_device:device,p_subscription:subscription},token);
 async function pushStatus(req,res,token){try{return await pushRpc('status',ensureDevice(req,res),token)}catch(e){return {unavailable:true};}}
 const grant=(email,password)=>upstream('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password}});
 const refreshes=new Map();
 async function renew(refresh){if(!refresh)fail(401,'Sign in first');if(refreshes.has(refresh))return refreshes.get(refresh);const p=upstream('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:refresh}});refreshes.set(refresh,p);try{return await p;}finally{setTimeout(()=>refreshes.delete(refresh),3000).unref?.();}}
 async function session(req,res){let token=cookieValue(req.headers.cookie,accessName),refresh=cookieValue(req.headers.cookie,refreshName);if(!token&&!refresh)fail(401,'Sign in first');
  if(token){try{return {token,s:await snapshot(token)};}catch(e){if(e.status!==401)throw e;}}
  let result;try{result=await renew(refresh);}catch(e){if(e.status===401)clear(res);throw e;}set(res,result);token=result.access_token;return {token,s:await snapshot(token)};
 }
 async function readBody(req,limit=64000){if(!String(req.headers['content-type']||'').startsWith('application/json'))fail(415,'JSON required');let b=req.body;if(b!==undefined){if(typeof b==='string'||Buffer.isBuffer(b)){if(Buffer.byteLength(b)>limit)fail(413,'Request too large');try{b=JSON.parse(b.toString());}catch{fail(400,'Invalid JSON');}}}else{const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)fail(413,'Request too large');chunks.push(chunk);}try{b=JSON.parse(Buffer.concat(chunks));}catch{fail(400,'Invalid JSON');}}if(!b||typeof b!=='object'||Array.isArray(b)||Buffer.byteLength(JSON.stringify(b))>limit)fail(400,'Invalid JSON');return b;}
 let attempts=[];
 return async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Robots-Tag','noindex, nofollow');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; media-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  const json=(status,data)=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data));};
  try{
   if(req.headers.host!==canonical.host)fail(403,'Use the configured application URL');const path=new URL(req.url,origin).pathname;
   if(['GET','HEAD'].includes(req.method)&&files.has(path)){const f=files.get(path);res.statusCode=200;res.setHeader('Content-Type',f.mime);if(path==='/sw.js')res.setHeader('Service-Worker-Allowed','/');return res.end(req.method==='HEAD'?undefined:f.bytes);}
   if(req.method==='GET'&&path==='/manifest.webmanifest'){res.setHeader('Content-Type','application/manifest+json');return res.end(JSON.stringify(manifest));}
   if(req.method==='POST'&&req.headers.origin!==origin)fail(403,'Invalid origin');
   if(req.method==='POST'&&path==='/login'){
    const b=await readBody(req);attempts=attempts.filter(t=>Date.now()-t<60000);if(attempts.length>=8)fail(429,'Too many login attempts');attempts.push(Date.now());
    const email=loginEmail(b.login),password=passwordField(b.password);const tokens=await grant(email,password);const s=await snapshot(tokens.access_token);
    if(s?.role!==(email===expectedAdmin?'admin':'recipient'))fail(403,'Account setup incomplete');set(res,tokens);appendCookie(res,cookie(deviceName,randomUUID(),31536000));return json(200,{ok:true});
   }
   if(req.method==='POST'&&path==='/logout'){let token=cookieValue(req.headers.cookie,accessName);const d=getDevice(req);if(d){try{const current=await session(req,res);token=current.token;await pushRpc('unsubscribe',d,token);}catch{/* browser unsubscribes too; never prevent sign-out */}}clear(res);if(token){try{await upstream('/auth/v1/logout?scope=local',{method:'POST',token});}catch{}}return json(200,{ok:true});}
   const {token,s}=await session(req,res);
   if(req.method==='GET'&&path==='/state')return json(200,view(s,await listMedia(token),await pushStatus(req,res,token),hosted?3:15));
   if(req.method==='POST'&&path==='/command'){
     const cmd=translateCommand(await readBody(req),s);
     if(cmd.p_action==='top_up')return json(200,await rpc('andy_top_up',{p_book:cmd.p_book,p_key:cmd.p_key,p_coupon:cmd.p_payload.coupon_id,p_amount:cmd.p_payload.amount},token));
     return json(200,await rpc('andy_v2_command',cmd,token));
   }
   if(req.method==='POST'&&path==='/password'){
     const b=await readBody(req);const next=passwordField(b.next);if(next.length<12)fail(400,'Use a password of at least 12 characters');const me=await upstream('/auth/v1/user',{token});const email=s.role==='admin'?expectedAdmin:internalRecipient;
     if(me?.email?.toLowerCase()!==email)fail(403,'Account setup incomplete');const reauth=await grant(email,passwordField(b.current));if(reauth.user?.id!==me.id)fail(403,'Account setup incomplete');await upstream('/auth/v1/user',{method:'PUT',token:reauth.access_token,body:{password:next}});if(getDevice(req)){try{await pushRpc('unsubscribe',getDevice(req),reauth.access_token);}catch{}}clear(res);try{await upstream('/auth/v1/logout?scope=global',{method:'POST',token:reauth.access_token});}catch{}return json(200,{ok:true});
   }
   if(req.method==='GET'&&path==='/export'){if(s.role!=='admin')fail(403,'Administrator required');res.setHeader('Content-Disposition','attachment; filename="andy-cloud-export.json"');return json(200,{exportedAt:now(),cloud:true,...view(s,await listMedia(token))});}
   if(req.method==='POST'&&path==='/media'){
     if(s.role!=='admin')fail(403,'Administrator required');
     const b=await readBody(req,hosted?4300000:21*1024*1024);if(!mediaIdOk(b.id))fail(400,'Invalid media slot');
     if(b.remove===true){await storage(mediaBucket,token,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:[b.id]})});return json(200,{ok:true});}
     const caption=stringField(b.caption??'',500,false),bytes=mediaBytes(b.id,b.mime,b.data);if(hosted&&bytes.length>3*1024*1024)fail(413,'Uploads are limited to 3 MB per file.');
     await storage(mediaBucket+'/'+b.id,token,{method:'POST',body:bytes,headers:{'Content-Type':b.mime,'x-upsert':'true','cache-control':'no-store','x-metadata':Buffer.from(JSON.stringify({caption}),'utf8').toString('base64')}});return json(200,{ok:true});
   }
   if(['GET','HEAD'].includes(req.method)&&path.startsWith('/media/')){
     const id=path.slice('/media/'.length);if(!mediaIdOk(id))fail(404,'Media not found');
     const range=req.headers.range; if(range&&!/^bytes=(?:[0-9]+-[0-9]*|-[0-9]+)$/.test(range))fail(416,'Invalid byte range');
     const remote=await storage('authenticated/'+mediaBucket+'/'+id,token,{headers:range?{Range:range}:{}});
     const mime=(remote.headers.get('content-type')||'').split(';')[0];if(!validMime(id,mime))fail(415,'Unsupported media type');
     const declared=Number(remote.headers.get('content-length'));if(declared>15*1024*1024)fail(413,'Media too large');
     const bytes=req.method==='HEAD'||hosted?null:Buffer.from(await remote.arrayBuffer());if(bytes&&bytes.length>15*1024*1024)fail(413,'Media too large');
     res.statusCode=remote.status;res.setHeader('Content-Type',mime);res.setHeader('Accept-Ranges','bytes');if(remote.headers.get('content-range'))res.setHeader('Content-Range',remote.headers.get('content-range'));if(bytes)res.setHeader('Content-Length',String(bytes.length));else if(remote.headers.get('content-length'))res.setHeader('Content-Length',remote.headers.get('content-length'));if(hosted&&req.method!=='HEAD'&&remote.body){let total=0;const limiter=new Transform({transform(chunk,_enc,cb){total+=chunk.length;if(total>15*1024*1024)cb(Error('Media too large'));else cb(null,chunk);}});await pipeline(Readable.fromWeb(remote.body),limiter,res);return;}return res.end(bytes||undefined);
   }
   if(req.method==='POST'&&['/delivery/subscribe','/delivery/unsubscribe','/delivery/test'].includes(path)){
     const b=await readBody(req),device=ensureDevice(req,res);
     if(path==='/delivery/subscribe'){const sub=b.subscription;if(!sub||typeof sub.endpoint!=='string'||sub.endpoint.length>2048||typeof sub.keys?.p256dh!=='string'||typeof sub.keys?.auth!=='string')fail(400,'Invalid push subscription');return json(200,await pushRpc('subscribe',device,token,sub));}
     if(path==='/delivery/test'&&b.channel!=='push')fail(400,'Only Web Push is enabled');
     return json(200,await pushRpc(path==='/delivery/test'?'test':'unsubscribe',device,token));
   }
   if(path.startsWith('/delivery/'))fail(409,'This notification delivery feature is not enabled.');
   fail(404,'Not found');
  }catch(e){if(!e.status)console.error('Cloud adapter error:',e.name);if(!res.headersSent)json(e.status||500,{error:e.status?e.message:'Something went wrong. Please try again.'});else res.end();}
 };
}

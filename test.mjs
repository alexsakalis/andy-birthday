import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
process.env.ANDY_ADMIN_EMAIL='admin@example.invalid';
process.env.ANDY_RECIPIENT_EMAIL='recipient@example.invalid';
const {createHandler,translateCommand,view,bookId}=await import('./app/backend.mjs');
const key='10000000-0000-4000-8000-000000000001';
const coupon={id:'movie-night',max_uses:3,remaining_uses:2,definition:{id:'movie-night',couponNumber:'003',title:'Movie Night',description:'Synthetic test',category:'Date Night',icon:'movie',variant:'hearts',indicatorStyle:'hearts'},sort_order:3,archived:false,hidden:false,secret:false,requires_wish:false,expires_at:null};
const snap={role:'recipient',welcome_opened:true,secret_discovered:false,coupons:[coupon],requests:[],events:[],audit:[],notifications:[]};
const admin={...snap,role:'admin'};
const base=()=>({key,action:'save_coupon',title:'New test',description:'Synthetic test',category:'Food',icon:'food',finePrint:'',max:3,archived:false,hidden:false,requiresSecret:false,requiresWish:false,expiresOn:'2027-03-14'});
test('snapshot adapts durable database availability and hides unimplemented features',()=>{const s=view(snap);assert.equal(s.coupons[0].remaining,2);assert.equal(s.giftOpened,true);assert.equal(s.mediaEnabled,true);assert.equal(s.delivery.emailConfigured,false);assert.equal(s.version,'2.8');});
test('redeem, status, and read commands retain original idempotency key',()=>{assert.deepEqual(translateCommand({key,action:'redeem',couponId:'movie-night',note:'note'},snap),{p_book:bookId,p_key:key,p_action:'redeem',p_payload:{coupon_id:'movie-night',note:'note'}});assert.equal(translateCommand({key,action:'status',id:key,status:'cancelled'},snap).p_action,'cancel');assert.equal(translateCommand({key,action:'status',id:key,status:'completed'},admin).p_action,'set_status');assert.deepEqual(translateCommand({key,action:'read'},snap).p_payload,{all:true});});
test('coupon edits require admin and local dates use Toronto time',()=>{assert.throws(()=>translateCommand(base(),snap),e=>e.status===403);const c=translateCommand(base(),admin);assert.equal(c.p_payload.expires_at,'2027-03-15T04:00:00.000Z');assert.throws(()=>translateCommand({...base(),expiresOn:'2027-02-30'},admin),e=>e.status===400);assert.equal(translateCommand({key,action:'status',id:key,status:'planned',planned:'2027-11-07'},admin).p_payload.planned_at,'2027-11-07T17:00:00.000Z');});
test('retry of created coupon produces same database command',()=>{const first=translateCommand(base(),admin);const p=first.p_payload;const s={...admin,coupons:[coupon,{id:p.coupon_id,definition:p.definition,max_uses:p.max_uses,sort_order:p.sort_order,archived:p.archived,hidden:p.hidden,secret:p.secret,requires_wish:p.requires_wish,expires_at:p.expires_at}]};assert.deepEqual(translateCommand(base(),s),first);});
test('HTTP adapter: username maps only to fixed internal account, passwords preserved, cookies protected, auth required',async()=>{
 let srv, origin, calls=[];const mock=async(url,options)=>{calls.push({url,method:options.method,body:options.body?JSON.parse(options.body):null,headers:options.headers});const path=new URL(url).pathname;let result;if(path==='/auth/v1/token')result={access_token:'synthetic-access',refresh_token:'synthetic-refresh',expires_in:3600,user:{id:key}};else if(path==='/rest/v1/rpc/andy_v2_snapshot')result=snap;else if(path==='/rest/v1/rpc/andy_v2_media')result=[];else if(path==='/rest/v1/rpc/andy_push_user')result=options.body&&JSON.parse(options.body).p_action==='status'?{publicKey:'B'+'a'.repeat(86),subscribed:false,jobs:[]}:{ok:true};else if(path==='/rest/v1/rpc/andy_v2_command')result={request_id:key,remaining_uses:1};else if(path==='/auth/v1/logout')return new Response(null,{status:204});else throw Error('Unexpected upstream');return new Response(JSON.stringify(result),{status:200});};
 await new Promise(r=>{srv=createServer();srv.listen(0,'127.0.0.1',r);});origin='http://127.0.0.1:'+srv.address().port;srv.on('request',createHandler({origin,fetchImpl:mock}));
 try{const post=(p,b,headers={})=>fetch(origin+p,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...headers},body:JSON.stringify(b)});
 assert.equal((await fetch(origin+'/state')).status,401);assert.equal(calls.length,0);
 assert.equal((await post('/login',{login:'anndrea',password:' synthetic password '},{Origin:'https://wrong.example'})).status,403);assert.equal(calls.length,0);
 assert.equal((await post('/login',{login:'outsider@example.invalid',password:'test'})).status,401);assert.equal(calls.length,0);
 const login=await post('/login',{login:'Anndrea',password:' synthetic password '});assert.equal(login.status,200);assert.equal(calls[0].body.email,'recipient@example.invalid');assert.equal(calls[0].body.password,' synthetic password ');assert.equal(calls[1].headers.Authorization,'Bearer synthetic-access');
 const cookies=login.headers.getSetCookie();assert.equal(cookies.length,3);assert.ok(cookies.every(c=>c.includes('HttpOnly')&&c.includes('SameSite=Strict')));assert.equal((await login.json()).access_token,undefined);
 const Cookie=cookies.map(v=>v.split(';')[0]).join('; ');const s=await fetch(origin+'/state',{headers:{Cookie}});assert.equal(s.status,200);assert.equal((await s.json()).role,'recipient');assert.match(s.headers.get('Cache-Control'),/no-store/);
 const command=await post('/command',{key,action:'redeem',couponId:'movie-night',note:''},{Cookie});assert.equal(command.status,200);assert.equal(calls.at(-1).body.p_key,key);assert.equal(calls.at(-1).headers.Authorization,'Bearer synthetic-access');
 assert.equal((await fetch(origin+'/export',{headers:{Cookie}})).status,403);assert.equal((await post('/media',{id:'photo-1'},{Cookie})).status,403);const logout=await post('/logout',{},{Cookie});assert.equal(logout.status,200);assert.ok(logout.headers.getSetCookie().every(c=>c.includes('Max-Age=0')));
 }finally{srv.closeAllConnections();await new Promise(r=>srv.close(r));}
});
test('cloud media metadata, placeholders, and imported historical status',()=>{
 const m={id:'photo-1',caption:'Synthetic caption',mime:'image/png',updated_at:'2026-01-01T00:00:00Z'};
 const v=view({...snap,requests:[{id:key,coupon_snapshot:{title:'Old coupon'},status:null,redeemed_at:'2026-01-01T00:00:00Z'}]},[m,{id:'music',mime:'audio/mpeg',caption:'Synthetic music'},{id:'photo-2',mime:'text/html'}]);
 assert.equal(v.photos[0].available,true);assert.equal(v.photos[0].caption,'Synthetic caption');assert.equal(v.photos[1].available,false);assert.equal(v.music.id,'music');assert.equal(v.requests[0].status,'imported');
});
test('private media HTTP access: upload, read ranges, remove, file validation and nonmember denial',async()=>{
 const png=Buffer.from([137,80,78,71,13,10,26,10,1,2,3]);let stored=null;let calls=[];let srv,origin;
 const mock=async(url,opts)=>{const path=new URL(url).pathname;calls.push({path,opts});
 if(path==='/rest/v1/rpc/andy_v2_snapshot')return Response.json(opts.headers.Authorization==='Bearer admin-test'?admin:snap);
 if(path==='/rest/v1/rpc/andy_v2_media')return Response.json(stored?[stored.meta]:[]);
 if(path==='/rest/v1/rpc/andy_push_user')return Response.json({publicKey:'B'+'a'.repeat(86),subscribed:false,jobs:[]});
 if(path==='/storage/v1/object/andy-private-media/photo-1'&&opts.method==='POST'){assert.equal(opts.headers.Authorization,'Bearer admin-test');assert.equal(opts.headers['x-upsert'],'true');stored={bytes:Buffer.from(opts.body),meta:{id:'photo-1',mime:opts.headers['Content-Type'],caption:JSON.parse(Buffer.from(opts.headers['x-metadata'],'base64')).caption,updated_at:'2026-01-01T00:00:00Z'}};return Response.json({Key:'andy-private-media/photo-1'});}
 if(path==='/storage/v1/object/authenticated/andy-private-media/photo-1'&&stored){return new Response(stored.bytes,{headers:{'content-type':'image/png'}});}
 if(path==='/storage/v1/object/andy-private-media'&&opts.method==='DELETE'){assert.deepEqual(JSON.parse(opts.body),{prefixes:['photo-1']});stored=null;return Response.json([]);}
 throw Error('Unexpected mock request '+path);
 };
 await new Promise(r=>{srv=createServer();srv.listen(0,'127.0.0.1',r);});origin='http://127.0.0.1:'+srv.address().port;srv.on('request',createHandler({origin,fetchImpl:mock}));
 try{const A='andy_v25_access=admin-test',R='andy_v25_access=recipient-test';const post=(b,cookie,requestOrigin=origin)=>fetch(origin+'/media',{method:'POST',headers:{'Content-Type':'application/json',Origin:requestOrigin,Cookie:cookie},body:JSON.stringify(b)});const data={id:'photo-1',mime:'image/png',data:png.toString('base64'),caption:'Synthetic caption'};
 assert.equal((await fetch(origin+'/media/photo-1')).status,401);assert.equal((await post(data,R)).status,403);assert.equal((await post(data,A,'https://wrong.example')).status,403);assert.equal((await post({...data,id:'../secret'},A)).status,400);assert.equal((await post({...data,mime:'image/jpeg'},A)).status,400);assert.equal((await post({...data,data:'invalid'},A)).status,400);assert.equal(stored,null);
 assert.equal((await post(data,A)).status,200);assert.equal(stored.meta.caption,'Synthetic caption');const state=await (await fetch(origin+'/state',{headers:{Cookie:R}})).json();assert.equal(state.photos[0].available,true);
 const img=await fetch(origin+'/media/photo-1',{headers:{Cookie:R}});assert.equal(img.status,200);assert.match(img.headers.get('cache-control'),/no-store/);assert.equal(img.headers.get('content-type'),'image/png');assert.deepEqual(Buffer.from(await img.arrayBuffer()),png);
 assert.equal((await fetch(origin+'/media/photo-1',{headers:{Cookie:R,Range:'bytes=1-2,4-5'}})).status,416);assert.equal((await post({id:'photo-1',remove:true},R)).status,403);assert.equal((await post({id:'photo-1',remove:true},A)).status,200);assert.equal(stored,null);
 }finally{srv.closeAllConnections();await new Promise(r=>srv.close(r));}
});
test('per-device push endpoints use authenticated user RPC and never expose tokens',async()=>{
 let srv,origin;const calls=[];const dev='30000000-0000-4000-8000-000000000001';let subscribed=false;
 const mock=async(url,opts)=>{const path=new URL(url).pathname;const body=opts.body?JSON.parse(opts.body):null;calls.push({path,body,headers:opts.headers});
 if(path==='/rest/v1/rpc/andy_v2_snapshot')return Response.json(admin);
 if(path==='/rest/v1/rpc/andy_v2_media')return Response.json([]);
 if(path==='/rest/v1/rpc/andy_push_user'){
  assert.equal(body.p_device,dev);assert.equal(opts.headers.Authorization,'Bearer synthetic-admin');
  if(body.p_action==='subscribe')subscribed=true;
  if(body.p_action==='unsubscribe')subscribed=false;
  if(body.p_action==='status')return Response.json({publicKey:'B'+'a'.repeat(86),subscribed,jobs:[]});
  return Response.json({ok:true});
 }
 throw Error('Unexpected endpoint');};
 await new Promise(r=>{srv=createServer();srv.listen(0,'127.0.0.1',r);});origin='http://127.0.0.1:'+srv.address().port;srv.on('request',createHandler({origin,fetchImpl:mock}));
 try{const Cookie='andy_v25_access=synthetic-admin; andy_v27_device='+dev;const post=(path,data,cookie=Cookie,requestOrigin=origin)=>fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:requestOrigin,Cookie:cookie},body:JSON.stringify(data)});
 const subscription={endpoint:'https://web.push.apple.com/synthetic-not-a-real-subscription',keys:{p256dh:'B'+'a'.repeat(86),auth:'a'.repeat(22)}};
 assert.equal((await post('/delivery/subscribe',{subscription},'')).status,401);
 assert.equal((await post('/delivery/subscribe',{subscription},Cookie,'https://wrong.example')).status,403);
 assert.equal((await post('/delivery/subscribe',{subscription:{endpoint:'invalid'}})).status,400);
 assert.equal((await post('/delivery/subscribe',{subscription})).status,200);
 const state=await(await fetch(origin+'/state',{headers:{Cookie}})).json();assert.equal(state.delivery.subscribed,true);assert.equal(state.delivery.pushConfigured,true);assert.equal(state.delivery.publicKey.length,87);assert.ok(!JSON.stringify(state).includes('synthetic-admin'));
 assert.equal((await post('/delivery/test',{channel:'email'})).status,400);
 assert.equal((await post('/delivery/test',{channel:'push'})).status,200);assert.equal(calls.at(-1).body.p_action,'test');
 assert.equal((await post('/delivery/unsubscribe',{})).status,200);assert.equal(subscribed,false);
 }finally{srv.closeAllConnections();await new Promise(r=>srv.close(r));}
});
test('Settings renders delivery controls and service worker receives push',()=>{
 const html=readFileSync(new URL('./app/index.html',import.meta.url),'utf8'),sw=readFileSync(new URL('./app/sw.js',import.meta.url),'utf8');
 assert.ok(html.includes('Send test notification'));assert.ok(sw.includes("addEventListener('push'"));assert.ok(sw.includes("addEventListener('notificationclick'"));
});
test('reset is admin-only and preserves the retry key without adding hearts',()=>{
 const b={key,action:'reset_coupon',couponId:'movie-night'};
 assert.deepEqual(translateCommand(b,admin),{p_book:bookId,p_key:key,p_action:'reset_coupon',p_payload:{coupon_id:'movie-night'}});
 assert.deepEqual(translateCommand(b,{...admin,coupons:[{...coupon,remaining_uses:3}]}),translateCommand(b,admin));
 assert.throws(()=>translateCommand(b,snap),e=>e.status===403);
 assert.throws(()=>translateCommand({...b,amount:3},admin),e=>e.status===400);
 assert.throws(()=>translateCommand({...b,couponId:''},admin),e=>e.status===400);
 assert.throws(()=>translateCommand({...b,action:'top_up',amount:3},admin),e=>e.status===400);
});
test('HTTP reset uses authenticated command and refills to the existing allowance',async()=>{
 let server,origin;const calls=[];
 const mock=async(url,options)=>{
  const path=new URL(url).pathname,body=options.body?JSON.parse(options.body):null;
  calls.push({path,body,authorization:options.headers.Authorization});
  if(path==='/rest/v1/rpc/andy_v2_snapshot')return Response.json(options.headers.Authorization==='Bearer admin-test'?admin:snap);
  if(path==='/rest/v1/rpc/andy_v2_command')return Response.json({coupon_id:'movie-night',reset:true,max_uses:3,remaining_uses:3});
  throw Error('Unexpected upstream '+path);
 };
 await new Promise(resolve=>{server=createServer();server.listen(0,'127.0.0.1',resolve)});origin='http://127.0.0.1:'+server.address().port;
 server.on('request',createHandler({origin,fetchImpl:mock}));
 try{
  const post=(data,cookie)=>fetch(origin+'/command',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(data)});
  const data={key,action:'reset_coupon',couponId:'movie-night'};
  assert.equal((await post(data)).status,401);
  assert.equal((await post(data,'andy_v25_access=recipient-test')).status,403);
  assert.equal((await post({...data,amount:3},'andy_v25_access=admin-test')).status,400);
  assert.equal((await post({...data,action:'top_up',amount:3},'andy_v25_access=admin-test')).status,400);
  assert.equal(calls.filter(c=>c.path.endsWith('/andy_v2_command')).length,0);
  for(let i=0;i<2;i++){
   const r=await post(data,'andy_v25_access=admin-test');assert.equal(r.status,200);assert.equal((await r.json()).remaining_uses,3);
  }
  const rpc=calls.filter(c=>c.path.endsWith('/andy_v2_command'));
  assert.equal(rpc.length,2);assert.deepEqual(rpc[0],rpc[1]);
  assert.equal(rpc[0].authorization,'Bearer admin-test');assert.deepEqual(rpc[0].body,{p_book:bookId,p_key:key,p_action:'reset_coupon',p_payload:{coupon_id:'movie-night'}});
  assert.ok(!calls.some(c=>c.path.endsWith('/andy_top_up')));
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
test('clean interface retains push and reset controls, with no additive top-ups',()=>{
 const html=readFileSync(new URL('./app/index.html',import.meta.url),'utf8');
 assert.doesNotMatch(html,/supabase|github|vercel|sqlite|local test passwords|private cloud app/i);
 assert.ok(html.includes('Reset coupons'));assert.ok(html.includes('After reset'));assert.ok(html.includes("send('reset_coupon'"));assert.ok(html.includes('Already full'));assert.ok(html.includes('Send test notification'));assert.ok(html.includes('Enable notifications'));
 assert.doesNotMatch(html,/data-topup-amount|topUpAmount|Add uses|Coupon topped up/);
});
test('personal experience is sourced only from the authorized snapshot',()=>{
 const experience={story:{welcomeTitle:'Synthetic greeting',reasons:['Synthetic note']},slots:[{id:'photo-1',caption:'Synthetic memory'}]};
 const v=view({...snap,experience});assert.equal(v.story.welcomeTitle,'Synthetic greeting');assert.equal(v.photos[0].caption,'Synthetic memory');assert.notEqual(view(snap).story.welcomeTitle,'Synthetic greeting');
 assert.throws(()=>view({role:'outsider',experience}),e=>e.status===403);
});

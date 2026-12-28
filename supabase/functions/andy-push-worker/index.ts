
const te=new TextEncoder();
const bytes=(v)=>te.encode(v);
const concat=(...xs)=>{const r=new Uint8Array(xs.reduce((a,b)=>a+b.length,0));let i=0;for(const x of xs){r.set(x,i);i+=x.length;}return r};
const b64=(a)=>btoa(String.fromCharCode(...a)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
function decode(s,n){if(typeof s!=="string"||!/^[A-Za-z0-9_-]+$/.test(s))throw Error("invalid key");const b=Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/")+"=".repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));if(b.length!==n||b64(b)!==s)throw Error("invalid key");return b}
function publicVapid(jwk){return b64(concat(new Uint8Array([4]),decode(jwk.x,32),decode(jwk.y,32)))}
async function validate(s){
 if(!s||typeof s.endpoint!=="string"||s.endpoint.length>2048)throw Error("invalid subscription");
 const u=new URL(s.endpoint),h=u.hostname;
 if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash||u.pathname==="/"||!(h==="fcm.googleapis.com"||h==="updates.push.services.mozilla.com"||h==="web.push.apple.com"||h.endsWith(".push.apple.com")||h==="wns.windows.com"||h.endsWith(".notify.windows.com")))throw Error("unsupported endpoint");
 const pub=decode(s.keys.p256dh,65),auth=decode(s.keys.auth,16);
 if(pub[0]!==4)throw Error("invalid point");
 const ua=await crypto.subtle.importKey("raw",pub,{name:"ECDH",namedCurve:"P-256"},false,[]);
 return {endpoint:u.href,pub,auth,ua};
}
async function vapid(jwk,endpoint){
 const head=b64(bytes(JSON.stringify({typ:"JWT",alg:"ES256"}))),claims=b64(bytes(JSON.stringify({aud:new URL(endpoint).origin,exp:Math.floor(Date.now()/1000)+12*3600,sub:"https://andy-birthday-sigma.vercel.app"}))),unsigned=head+"."+claims;
 const key=await crypto.subtle.importKey("jwk",jwk,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
 const sig=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,bytes(unsigned)));
 return "vapid t="+unsigned+"."+b64(sig)+", k="+publicVapid(jwk);
}
async function derive(ikm,salt,info,n){const k=await crypto.subtle.importKey("raw",ikm,"HKDF",false,["deriveBits"]);return new Uint8Array(await crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt,info},k,n*8))}
async function encrypt(s,message){
 const sender=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]),pub=new Uint8Array(await crypto.subtle.exportKey("raw",sender.publicKey)),shared=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:s.ua},sender.privateKey,256)),salt=crypto.getRandomValues(new Uint8Array(16));
 const ikm=await derive(shared,s.auth,concat(bytes("WebPush: info\0"),s.pub,pub),32),key=await derive(ikm,salt,bytes("Content-Encoding: aes128gcm\0"),16),nonce=await derive(ikm,salt,bytes("Content-Encoding: nonce\0"),12);
 const plain=concat(bytes(message),new Uint8Array([2]));if(plain.length>3993)throw Error("payload too large");
 const enc=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,tagLength:128},await crypto.subtle.importKey("raw",key,"AES-GCM",false,["encrypt"]),plain));
 const head=new Uint8Array(21);head.set(salt);new DataView(head.buffer).setUint32(16,4096);head[20]=pub.length;return concat(head,pub,enc);
}
const url=Deno.env.get("SUPABASE_URL"),secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
Deno.serve(async req=>{
 if(req.method!=="POST")return new Response(null,{status:405});
 const tok=req.headers.get("x-andy-worker");
 if(!tok||!/^[0-9a-f]{64}$/.test(tok))return new Response(null,{status:401});
 if(!url||!secret)return new Response(null,{status:503});
 let stage="config";
 async function rpc(action,data={}){
  stage=action;
  const r=await fetch(url+"/rest/v1/rpc/andy_push_worker",{method:"POST",headers:{apikey:secret,Authorization:"Bearer "+secret,"Content-Type":"application/json"},body:JSON.stringify({p_token:tok,p_action:action,p_data:data}),signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw Object.assign(Error("worker RPC rejected"),{status:r.status});return await r.json();
 }
 try {
  let {jwk}=await rpc("config");
  if(!jwk){
   stage="generate-key";
   const keys=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]),k=await crypto.subtle.exportKey("jwk",keys.privateKey);
   await rpc("init",{jwk:k,publicKey:publicVapid(k)});({jwk}=await rpc("config"));
  }
  if(!jwk)return new Response(null,{status:503});
  let processed=0;
  for(let i=0;i<3;i++){
   const job=await rpc("claim");if(!job)break;
   let outcome="failed",sub;
   try{sub=await validate(job.subscription)}catch{outcome="expired"}
   if(sub){
    try{
     const r=await fetch(sub.endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(7000),headers:{Authorization:await vapid(jwk,sub.endpoint),"Content-Encoding":"aes128gcm","Content-Type":"application/octet-stream",TTL:"3600",Urgency:"normal",Topic:job.id.replace(/-/g,"").slice(0,32)},body:await encrypt(sub,JSON.stringify({tag:job.id}))});
     outcome=r.ok?"accepted":r.status===404||r.status===410?"expired":r.status===429||r.status>=500?"retry":"failed";
     await r.body?.cancel();
    }catch{outcome="retry"}
   }
   await rpc("finish",{id:job.id,lease:job.lease,outcome});processed++;
  }
  return Response.json({ok:true,processed});
 }catch(e){console.error("Andy push worker",stage,e.name,e.status||0);return new Response(null,{status:e.status===401||e.status===403?403:503})}
});
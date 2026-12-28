import {createHandler} from './app/backend.mjs';
const handlers=new Map();
// Restrict host to the existing project and Vercel's deployment URLs for it.
export function allowedHost(host,env=process.env){
 if(typeof host!=='string'||host!==host.toLowerCase()||host.length>150)return false;
 const exact=['andy-birthday-sigma.vercel.app','andy-birthday-alexsakalis-projects.vercel.app','andy-birthday-git-main-alexsakalis-projects.vercel.app'];
 return exact.includes(host)||(/^andy-birthday-[a-z0-9-]+-alexsakalis-projects\.vercel\.app$/.test(host)&&(host===env.VERCEL_URL||!env.VERCEL_URL||host===env.VERCEL_BRANCH_URL));
}
export default async function serve(req,res){
 const host=req.headers.host;
 if(!allowedHost(host)){res.statusCode=403;res.setHeader('Cache-Control','no-store');return res.end('Invalid application host');}
 const origin='https://'+host;
 const original=new URL(req.url,origin);
 // Build Output API rewrite passes the captured original pathname explicitly.
 const route=original.pathname==='/api/andy'?original.searchParams.get('__andy_route'):original.pathname;
 if(typeof route!=='string'||!/^\/(?:|state|login|logout|password|command|export|media(?:\/(?:music|photo-[1-6]))?|delivery\/(?:subscribe|unsubscribe|test)|manifest\.webmanifest|sw\.js|offline\.html|icon(?:-\d+)?\.(?:png|svg))$/.test(route)){res.statusCode=404;res.setHeader('Cache-Control','no-store');return res.end('Not found');}
 req.url=route;
 if(!handlers.has(origin)){if(handlers.size>4)handlers.clear();handlers.set(origin,createHandler({origin,hosted:true}));}
 return handlers.get(origin)(req,res);
}

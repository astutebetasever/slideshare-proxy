// slideshare-proxy (Netlify): GET /.netlify/functions/slideshare-proxy?url=<slideshare-url>[&width=638][&debug=1][&summary=1][&nocache=1]
// FAST PATH: translate-mirror ID-only first, rotating mirror domains
// (www/de/pt/es/fr-slideshare-net.translate.goog) x languages
// (_x_tr_tl=en/es/fr/de/pt/hi/ur), with retry. Search (DDG/Bing,
// Brave/Mojeek fallback) only if mirror fails. Successful results are
// cached in-memory (warm instance, 1h) + CDN cache headers.
// Total from metadata; images pattern-generated (>100 OK); og:image group
// preferred; width upgrade HEAD-validated. Includes ms/route/cached. CORS: *
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Content-Type':'application/json; charset=utf-8'};
const reply=(s,o,x)=>({statusCode:s,headers:{...CORS,...(x||{})},body:JSON.stringify(o)});
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36';
const CACHE=new Map();const TTL=3600e3;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function get(u){const r=await fetch(u,{redirect:'follow',headers:{'User-Agent':UA,'Accept':'text/html,application/xhtml+xml','Accept-Language':'en-US,en;q=0.9'}});return{status:r.status,finalUrl:r.url,html:await r.text()};}
function decodeAll(s){let out=s.replace(/&amp;/g,'&');for(let i=0;i<3;i++){try{const d=decodeURIComponent(out);if(d===out)break;out=d;}catch{break;}}return out.replace(/\\u002F/gi,'/').replace(/\\\//g,'/');}
function slugForId(html,id){
 let clean=decodeAll(html);
 const blobs=clean.match(/a1[A-Za-z0-9_-]{24,}/g)||[];
 for(const b of blobs){try{clean+=' '+Buffer.from(b.slice(2),'base64url').toString('utf8');}catch{}}
 clean=decodeAll(clean);
 const re=new RegExp('slideshare(?:-net\\.translate\\.goog|\\.net)/slideshow/([a-z0-9][a-z0-9-]*)/'+id+'(?![0-9])','gi');
 const counts=new Map();let m;
 while((m=re.exec(clean))){const s=m[1].toLowerCase();counts.set(s,(counts.get(s)||0)+1);}
 let best=null,bn=0;for(const[s,n]of counts)if(n>bn){best=s;bn=n;}
 return best;
}
async function canonicalSlug(id,slug,attempts){
 const words=slug.replace(/-\d+$/,'').replace(/-/g,' ');
 const qs=[['duckduckgo','site:slideshare.net/slideshow/ "'+id+'"'],['bing','site:slideshare.net/slideshow/ "'+id+'"'],['duckduckgo-lite','slideshare "'+words+'" '+id],['bing','slideshare "'+words+'" '+id],['brave','"'+id+'" slideshare'],['mojeek','slideshare '+words+' '+id],['bing','slideshare "'+words+'"'],['brave','slideshare "'+words+'"']];
 const bases={bing:'https://www.bing.com/search?q=',duckduckgo:'https://html.duckduckgo.com/html/?q=','duckduckgo-lite':'https://lite.duckduckgo.com/lite/?q=',brave:'https://search.brave.com/search?q=',mojeek:'https://www.mojeek.com/search?q='};
 for(const[engine,query]of qs){
  try{const r=await get(bases[engine]+encodeURIComponent(query));const s=slugForId(r.html,id);attempts.push({search:engine,query,status:r.status,bytes:r.html.length,slug:s});if(s)return s;}
  catch(e){attempts.push({search:engine,query,error:String((e&&e.message)||e)});}
 }
 return null;
}
function totalFromMetadata(clean,parsedMax){
 const keyed=[/"(?:totalSlides|total_slides|slideCount|slidesCount|slides_count|numberOfSlides|numSlides|pageCount|totalPages|total_pages)"\s*:\s*"?(\d{1,4})/gi,/(?:data-total-slides|data-slide-count|data-total-pages|total-slides|slide-count)\s*=\s*["'](\d{1,4})/gi,/Slide\s+\d+\s+of\s+(\d{1,4})/gi,/"slides"\s*:\s*\{[^}]{0,200}?"(?:count|total)"\s*:\s*(\d{1,4})/gi];
 const counts=new Map();
 for(const re of keyed){let m;while((m=re.exec(clean))){const n=parseInt(m[1],10);if(n>0&&n<=2000)counts.set(n,(counts.get(n)||0)+1);}}
 if(counts.size){let best=null,bn=-1;for(const[n,c]of counts){if(c>bn||(c===bn&&n>best)){best=n;bn=c;}}return{total:best,via:'keyed-metadata',candidates:[...counts.keys()]};}
 const loose=[...clean.matchAll(/(\d{1,4})\s+(?:slides|pages)\b/gi)].map(m=>parseInt(m[1],10)).filter(n=>n>=parsedMax&&n<=2000);
 if(loose.length){const freq=new Map();for(const n of loose)freq.set(n,(freq.get(n)||0)+1);let best=null,bn=-1;for(const[n,c]of freq){if(c>bn||(c===bn&&n>best)){best=n;bn=c;}}return{total:best,via:'text-metadata',candidates:[...freq.keys()]};}
 return{total:null,via:null,candidates:[]};
}
function parse(html){
 const clean=decodeAll(html);
 const tm=clean.match(/<meta[^>]+property=["']og:title["'][^>]+content="([^"]+)"/i)||clean.match(/<title[^>]*>([^<]+)<\/title>/i);
 const og=clean.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
 const found=clean.match(/https?:\/\/[^"'\s<>]+?\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s<>]*)?/gi)||[];
 const groups=new Map();
 for(const item of found){const url=item.replace(/[),.;]+$/,'');if(!/slidesharecdn\.com/i.test(url))continue;if(/avatar|logo|sprite/i.test(url))continue;const m=url.match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i);if(!m)continue;const base=m[1],index=parseInt(m[2],10),width=parseInt(m[3],10);if(!groups.has(base))groups.set(base,new Map());const g=groups.get(base);const prev=g.get(index);if(!prev||width>prev.width)g.set(index,{index,width,url});}
 let slides=[];
 const ogBase=og?((og[1].match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i)||[])[1]):null;
 if(ogBase&&groups.has(ogBase))slides=[...groups.get(ogBase).values()].sort((a,b)=>a.index-b.index);
 else if(og){const m=og[1].match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i);if(m)slides=[{index:parseInt(m[2],10),width:parseInt(m[3],10),url:og[1]}];}
 if(!slides.length)for(const g of groups.values()){const arr=[...g.values()].sort((a,b)=>a.index-b.index);if(arr.length>slides.length)slides=arr;}
 const parsedMax=slides.length?Math.max(...slides.map(s=>s.index)):0;
 const meta=totalFromMetadata(clean,parsedMax);
 return{title:tm?tm[1].trim():null,slides,parsedMax,total:meta.total,totalVia:meta.via,totalCandidates:meta.candidates,ogImage:og?og[1]:null};
}
const MIRROR_HOSTS=['www','de','pt','es','fr'];
const MIRROR_LANGS=['en','es','fr','de','pt','hi','ur'];
function mirrorCombos(id,path){
 const start=id?parseInt(id,10)%35:0;const out=[];
 for(let i=0;i<7;i++){const h=MIRROR_HOSTS[(start+i)%MIRROR_HOSTS.length];const tl=MIRROR_LANGS[(start+i)%MIRROR_LANGS.length];out.push({host:h,tl,url:'https://'+h+'-slideshare-net.translate.goog'+path+'?_x_tr_sl=auto&_x_tr_tl='+tl+'&_x_tr_hl='+tl});}
 return out;
}
exports.handler=async(event)=>{
 const t0=Date.now();
 if(event.httpMethod==='OPTIONS')return{statusCode:204,headers:CORS,body:''};
 const q=event.queryStringParameters||{};const raw=q.url||q.u||'';
 if(!raw)return reply(400,{error:'Missing url parameter',usage:'/.netlify/functions/slideshare-proxy?url=https://www.slideshare.net/slideshow/example/123',ms:Date.now()-t0});
 let target;try{target=new URL(raw);}catch{return reply(400,{error:'Invalid url',ms:Date.now()-t0});}
 if(!/(^|\.)slideshare\.net$/i.test(target.hostname))return reply(400,{error:'Only slideshare.net URLs are allowed',ms:Date.now()-t0});
 const parts=target.pathname.split('/').filter(Boolean);
 const id=(parts.filter(p=>/^\d+$/.test(p)).pop())||null;
 const givenSlug=parts.length>=2?parts[parts.length-(id?2:1)]:'';
 const want0=parseInt(q.width,10)||638;
 const cacheKey=id?id+':'+want0:null;
 if(cacheKey&&!q.nocache){const hit=CACHE.get(cacheKey);if(hit&&hit.expires>Date.now()){const out={...hit.out,cached:true,ms:Date.now()-t0};if(q.summary)return reply(200,{title:out.title,id,canonicalSlug:out.canonicalSlug,usedSlug:out.usedSlug,total:out.total,count:out.count,parsed:out.parsed,totalVia:out.totalVia,route:out.route,cached:true,ms:out.ms,first:out.images[0],last:out.images[out.images.length-1]});return reply(200,out,{'Cache-Control':'public, max-age=3600, stale-while-revalidate=86400','Netlify-CDN-Cache-Control':'public, s-maxage=3600, stale-while-revalidate=86400'});}}
 const attempts=[];const tried=new Set();
 let best=null,bestUrl=null,bestFinal=null,route=null,canonical=null;
 const ok=p=>p.slides.length>1||(p.slides.length>=1&&p.total>=p.slides.length);
 async function tryFetch(u,label,force){
  if(!force&&tried.has(u))return false;tried.add(u);
  try{const r=await get(u);const p=parse(r.html);attempts.push({route:label,url:u,finalUrl:r.finalUrl,status:r.status,title:p.title,parsed:p.slides.length,parsedMax:p.parsedMax,total:p.total,totalVia:p.totalVia,bytes:r.html.length,ms:Date.now()-t0});
   const score=Math.max(p.total||0,p.parsedMax);
   if(p.slides.length&&(!best||score>Math.max(best.total||0,best.parsedMax))){best=p;bestUrl=u;bestFinal=r.finalUrl;route=label;}
   return ok(p);
  }catch(e){attempts.push({route:label,url:u,error:String((e&&e.message)||e)});return false;}
 }
 async function tryMirror(path,label,limit){
  const combos=mirrorCombos(id,path).slice(0,limit||7);
  for(let i=0;i<combos.length;i++){
   if(await tryFetch(combos[i].url,label+':'+combos[i].host+'/'+combos[i].tl))return true;
   if(i<combos.length-1)await sleep(120*(i+1));
  }
  // retry first combo once (transient mirror/rate-limit failures)
  await sleep(400);
  return tryFetch(combos[0].url,label+'-retry:'+combos[0].host+'/'+combos[0].tl,true);
 }
 let done=false;
 if(id)done=await tryMirror('/slideshow/'+id,'translate-id-only',7);
 if(!done&&id&&givenSlug)done=await tryMirror('/slideshow/'+givenSlug+'/'+id,'translate-given-slug',3);
 if(!done&&id){canonical=await canonicalSlug(id,givenSlug,attempts);if(canonical)done=await tryMirror('/slideshow/'+canonical+'/'+id,'search-canonical',3);}
 if(!done){
  const bare=givenSlug.replace(new RegExp('-'+id+'$'),'');
  const slugs=[...new Set([bare,'the-'+bare,bare+'-'+id,'the-'+bare+'-'+id,bare+'-pdf'].filter(Boolean))];
  for(const s of slugs){if(id&&await tryMirror('/slideshow/'+s+'/'+id,'translate-variant',2)){done=true;break;}}
  if(!done)done=await tryFetch(target.toString(),'direct');
  if(!done)for(const h of['de.slideshare.net','pt.slideshare.net','es.slideshare.net','fr.slideshare.net']){const u=new URL(target.toString());u.hostname=h;if(await tryFetch(u.toString(),'regional'))break;}
 }
 if(!best||!best.slides.length)return reply(502,{error:'SlideShare fetch returned no slide images',source:target.toString(),id,canonicalSlug:canonical,route,cached:false,count:0,images:[],slides:[],ms:Date.now()-t0,attempts:q.summary?attempts:attempts});
 const template=best.slides.reduce((a,b)=>b.width>a.width?b:a,best.slides[0]);
 let want=want0;
 if(want>template.width){try{const probe=template.url.replace(/-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+want+'.$2');const hr=await fetch(probe,{method:'HEAD',headers:{'User-Agent':UA}});if(!hr.ok)want=template.width;}catch{want=template.width;}}
 const total=Math.min(2000,Math.max(best.total||0,best.parsedMax,best.slides.length));
 const byIndex=new Map(best.slides.map(s=>[s.index,s]));
 const slides=[];
 for(let i=1;i<=total;i++){
  const s=byIndex.get(i);
  let url=s?s.url:template.url.replace(/-(\d+)-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+i+'-$2.$3');
  const w=s?s.width:template.width;
  if(w<want)url=url.replace(/-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+want+'.$2');
  slides.push({index:i,width:Math.max(w,want),url});
 }
 const finalSlug=bestFinal&&id?slugForId(bestFinal,id):null;
 const usedSlug=finalSlug||canonical||givenSlug;
 if(!canonical)canonical=finalSlug;
 const ms=Date.now()-t0;
 const out={title:best.title,source:target.toString(),canonical:id?'https://www.slideshare.net/slideshow/'+usedSlug+'/'+id:null,canonicalSlug:canonical,usedSlug,id,total,count:slides.length,parsed:best.slides.length,totalVia:best.totalVia,route,cached:false,ms,images:slides.map(s=>s.url),slides};
 if(cacheKey)CACHE.set(cacheKey,{out:{...out},expires:Date.now()+TTL});
 if(q.summary)return reply(200,{title:out.title,id,canonicalSlug:canonical,usedSlug,total,count:out.count,parsed:out.parsed,totalVia:best.totalVia,route,cached:false,ms,first:slides[0].url,last:slides[slides.length-1].url});
 if(q.debug){out.attempts=attempts;out.fetched=bestUrl;out.finalUrl=bestFinal;out.totalCandidates=best.totalCandidates;out.ogImage=best.ogImage;}
 return reply(200,out,{'Cache-Control':'public, max-age=3600, stale-while-revalidate=86400','Netlify-CDN-Cache-Control':'public, s-maxage=3600, stale-while-revalidate=86400'});
};

// slideshare-proxy (Netlify): GET /.netlify/functions/slideshare-proxy?url=<slideshare-url>[&width=638][&debug=1][&summary=1][&nocache=1]
// Given-slug mirror FIRST (max 3), ID-only fallback (max 6), early exit
// 3x ID-only 404/410 or 3x 429; search fallback. Group word-overlap.
// Total: og metadata; if total<=parsedMax probe pattern (HEAD exp+binary).
// Width/quality-segment validated by HEAD (2048=/75/ vs 638=/85/ etc).
// Cache 24h/6h. CORS: *
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Content-Type':'application/json; charset=utf-8'};
const CACHE_HDR={'Cache-Control':'public, max-age=3600, stale-while-revalidate=86400','Netlify-CDN-Cache-Control':'public, s-maxage=86400, stale-while-revalidate=604800'};
const reply=(s,o,x)=>({statusCode:s,headers:{...CORS,...(x||{})},body:JSON.stringify(o)});
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36';
const CACHE=new Map();const TTL=86400e3;const NEG_TTL=21600e3;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function get(u){const r=await fetch(u,{redirect:'follow',headers:{'User-Agent':UA,'Accept':'text/html,application/xhtml+xml','Accept-Language':'en-US,en;q=0.9'}});return{status:r.status,finalUrl:r.url,html:await r.text()};}
async function headOk(u){try{const r=await fetch(u,{method:'HEAD',headers:{'User-Agent':UA}});return r.ok;}catch{return false;}}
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
 const words=(slug||'').replace(/-\d+$/,'').replace(/-/g,' ');
 const qs=[['duckduckgo','site:slideshare.net/slideshow/ "'+id+'"'],['bing','site:slideshare.net/slideshow/ "'+id+'"'],['bing','slideshare "'+words+'" '+id]];
 const bases={bing:'https://www.bing.com/search?q=',duckduckgo:'https://html.duckduckgo.com/html/?q='};
 for(const[engine,query]of qs){
  try{const r=await get(bases[engine]+encodeURIComponent(query));const s=slugForId(r.html,id);attempts.push({search:engine,query,status:r.status,bytes:r.html.length,slug:s});if(s)return s;}
  catch(e){attempts.push({search:engine,query,error:String((e&&e.message)||e)});}
 }
 return null;
}
function totalFromOgMetadata(clean,parsedMax,ogBase,id){
 const slideOf=new Map();
 for(const m of clean.matchAll(/Slide\s+(\d+)\s+of\s+(\d{1,4})/gi)){const n=parseInt(m[2],10);if(n>0&&n<=2000)slideOf.set(n,(slideOf.get(n)||0)+1);}
 if(slideOf.size){let best=null,bn=-1;for(const[n,c]of slideOf){if(c>bn||(c===bn&&n>best)){best=n;bn=c;}}return{total:best,via:'og-slide-of',candidates:[...slideOf.keys()]};}
 const anchors=[];
 if(ogBase){let i=clean.indexOf(ogBase);while(i>=0&&anchors.length<5){anchors.push(i);i=clean.indexOf(ogBase,i+1);}}
 if(id){let i=clean.indexOf(id);while(i>=0&&anchors.length<12){anchors.push(i);i=clean.indexOf(id,i+1);}}
 const counts=new Map();
 const patterns=[/"(?:totalSlides|total_slides|total_slides_count|slideCount|slidesCount|slides_count|slide_count|numberOfSlides|numSlides|num_slides|pageCount|page_count|totalPages|total_pages)"\s*:\s*"?(\d{1,4})/gi,/(\d{1,4})\s+(?:slides|pages)\b/gi];
 for(const a of anchors){const win=clean.slice(Math.max(0,a-6000),a+6000);for(const re of patterns){let m;re.lastIndex=0;while((m=re.exec(win))){const n=parseInt(m[1],10);if(n>=parsedMax&&n<=2000)counts.set(n,(counts.get(n)||0)+1);}}}
 if(counts.size){let best=null,bn=-1;for(const[n,c]of counts){if(c>bn||(c===bn&&n>best)){best=n;bn=c;}}return{total:best,via:'og-keyed-metadata',candidates:[...counts.keys()]};}
 return{total:null,via:null,candidates:[]};
}
function parse(html,id,givenSlug,finalSlug){
 const clean=decodeAll(html);
 const tm=clean.match(/<meta[^>]+property=["']og:title["'][^>]+content="([^"]+)"/i)||clean.match(/<meta[^>]+content="([^"]+)"[^>]+property=["']og:title["']/i)||clean.match(/<title[^>]*>([^<]+)<\/title>/i);
 const og=clean.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)||clean.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
 const found=clean.match(/https?:\/\/[^"'\s<>]+?\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s<>]*)?/gi)||[];
 const groups=new Map();
 for(const item of found){const url=item.replace(/[),.;]+$/,'');if(!/slidesharecdn\.com/i.test(url))continue;if(/avatar|logo|sprite/i.test(url))continue;const m=url.match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i);if(!m)continue;const base=m[1],index=parseInt(m[2],10),width=parseInt(m[3],10);if(!groups.has(base))groups.set(base,new Map());const g=groups.get(base);const prev=g.get(index);if(!prev||width>prev.width)g.set(index,{index,width,url});}
 let slides=[];let groupRejected=false;
 const ogUrl=og?og[1]:null;
 const ogBase=ogUrl?((ogUrl.match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i)||[])[1]):null;
 let ogSeg=ogUrl?((ogUrl.match(/slidesharecdn\.com\/([^/]+)\//i)||[])[1]):null;
 if(ogSeg==='ss_thumbnails')ogSeg=null;
 const ogFile=ogUrl?ogUrl.split('/').pop().replace(/\.(?:jpg|jpeg|png|webp).*$/i,''):'';
 const ogCore=ogFile.replace(/-\d{6,}.*$/,'').replace(/-thumbnail$/,'');
 const titleSlug=tm?tm[1].toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''):'';
 const rawTokens=[ogSeg,ogCore,finalSlug,givenSlug,titleSlug].filter(Boolean).map(s=>s.toLowerCase());
 const tokens=[...rawTokens,...rawTokens.map(s=>s.replace(/-/g,''))];
 const stop=new Set(['the','and','for','with','from','your','you','how','what','slideshare','final','presentation','slides','slide','pdf']);
 const words=[...new Set(rawTokens.join('-').split('-').filter(w=>w.length>=4&&!stop.has(w)&&!/^\d+$/.test(w)))];
 const metaPre=totalFromOgMetadata(clean,1,ogBase,id);
 if(ogBase&&groups.has(ogBase))slides=[...groups.get(ogBase).values()].sort((a,b)=>a.index-b.index);
 else{
  let bestKey=null,bestLen=0,bestScore=0;
  for(const[base,g]of groups){const low=base.toLowerCase();const lowFlat=low.replace(/-/g,'');const exact=tokens.some(t=>t.length>=8&&(low.includes(t)||lowFlat.includes(t)));const hits=words.filter(w=>lowFlat.includes(w));const score=exact?99:hits.length+(hits.some(w=>w.length>=8)?0.5:0);if((exact||hits.length>=2||(hits.length===1&&hits[0].length>=8))&&(score>bestScore||(score===bestScore&&g.size>bestLen))){bestKey=base;bestLen=g.size;bestScore=score;}}
  if(!bestKey&&metaPre.total){for(const[base,g]of groups){const mx=Math.max(...g.keys());if((g.size===metaPre.total||mx===metaPre.total)&&g.size>bestLen){bestKey=base;bestLen=g.size;}}}
  if(bestKey)slides=[...groups.get(bestKey).values()].sort((a,b)=>a.index-b.index);
  else if(ogUrl){const m=ogUrl.match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i);if(m)slides=[{index:parseInt(m[2],10),width:parseInt(m[3],10),url:ogUrl}];else groupRejected=groups.size>0;}
  else groupRejected=groups.size>0;
 }
 const parsedMax=slides.length?Math.max(...slides.map(s=>s.index)):0;
 const meta=totalFromOgMetadata(clean,parsedMax,ogBase,id);
 const groupInfo=[...groups.entries()].map(([b,g])=>({base:b.slice(-70),size:g.size,max:Math.max(...g.keys())})).sort((a,b)=>b.size-a.size).slice(0,5);
 return{title:tm?tm[1].trim():null,slides,parsedMax,total:meta.total,totalVia:meta.via,totalCandidates:meta.candidates,ogImage:ogUrl,groupRejected,groupInfo};
}
const segOf=u=>{const m=u.match(/slidesharecdn\.com\/[^/]+\/(\d{2})\//i);return m?m[1]:null;};
const withSeg=(u,seg)=>seg?u.replace(/(slidesharecdn\.com\/[^/]+\/)\d{2}(\/)/i,'$1'+seg+'$2'):u;
async function resolveSegment(template,want){
 const orig=segOf(template.url);if(!orig)return null;
 const base=template.url.replace(/-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+want+'.$2');
 for(const seg of[...new Set([orig,'85','95','75'])]){if(await headOk(withSeg(base,seg)))return seg;}
 return orig;
}
async function probeTotal(template,parsedMax,seg){
 const pw=Math.min(template.width,638);
 const urlFor=i=>withSeg(template.url.replace(/-(\d+)-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+i+'-'+pw+'.$3'),seg);
 const exists=i=>headOk(urlFor(i));
 if(!(await exists(parsedMax+1)))return parsedMax;
 let lo=parsedMax+1,hi=Math.max(lo*2,lo+1);
 while(hi<=2000&&await exists(hi)){lo=hi;hi*=2;}
 hi=Math.min(hi,2001);
 while(lo+1<hi){const mid=Math.floor((lo+hi)/2);if(await exists(mid))lo=mid;else hi=mid;}
 return lo;
}
const MIRROR_HOSTS=['www','de','pt','es','fr'];
const MIRROR_LANGS=['en','es','fr','de','pt','hi','ur'];
function mirrorCombos(id,path){
 const start=id?parseInt(id,10)%35:0;const out=[];const seen=new Set();
 for(let i=0;i<10;i++){const h=MIRROR_HOSTS[(start+i)%MIRROR_HOSTS.length];const tl=MIRROR_LANGS[(start+Math.floor(i/2)+i)%MIRROR_LANGS.length];const key=h+'/'+tl;if(seen.has(key))continue;seen.add(key);out.push({host:h,tl,url:'https://'+h+'-slideshare-net.translate.goog'+path+'?_x_tr_sl=auto&_x_tr_tl='+tl+'&_x_tr_hl='+tl});}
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
 let givenSlug=parts.length>=2?parts[parts.length-(id?2:1)]:'';
 if(givenSlug==='slideshow')givenSlug='';
 const want0=parseInt(q.width,10)||638;
 const cacheKey=id?id+':'+want0:null;
 if(cacheKey&&!q.nocache){const hit=CACHE.get(cacheKey);if(hit&&hit.expires>Date.now()){
  if(hit.error)return reply(502,{...hit.error,cached:true,ms:Date.now()-t0});
  const out={...hit.out,cached:true,ms:Date.now()-t0};
  if(q.summary)return reply(200,{title:out.title,id,canonicalSlug:out.canonicalSlug,usedSlug:out.usedSlug,total:out.total,count:out.count,parsed:out.parsed,totalVia:out.totalVia,route:out.route,cached:true,ms:out.ms,first:out.images[0],last:out.images[out.images.length-1]});
  return reply(200,out,CACHE_HDR);
 }}
 const attempts=[];const tried=new Set();
 let best=null,bestUrl=null,bestFinal=null,route=null,canonical=null,gone=0,rateLimitedCount=0;
 const ok=p=>p.slides.length>=1;
 async function tryFetch(u,label){
  if(tried.has(u))return false;tried.add(u);
  try{const r=await get(u);const finalSlug=id?slugForId(r.finalUrl,id):null;const p=parse(r.html,id,givenSlug,finalSlug);attempts.push({route:label,url:u,finalUrl:r.finalUrl,status:r.status,title:p.title,parsed:p.slides.length,parsedMax:p.parsedMax,total:p.total,totalVia:p.totalVia,groupRejected:p.groupRejected,groups:p.groupInfo,ogImage:p.ogImage,bytes:r.html.length,ms:Date.now()-t0});
   if((r.status===404||r.status===410)&&label.startsWith('translate-id-only'))gone++;
   if(r.status===429)rateLimitedCount++;
   const score=Math.max(p.total||0,p.parsedMax);
   if(p.slides.length&&(!best||score>Math.max(best.total||0,best.parsedMax))){best=p;bestUrl=u;bestFinal=r.finalUrl;route=label;}
   return ok(p);
  }catch(e){attempts.push({route:label,url:u,error:String((e&&e.message)||e)});return false;}
 }
 async function tryMirror(path,label,limit){
  const combos=mirrorCombos(id,path).slice(0,limit||3);
  for(let i=0;i<combos.length;i++){
   const before429=rateLimitedCount;
   if(await tryFetch(combos[i].url,label+':'+combos[i].host+'/'+combos[i].tl))return true;
   if(gone>=3||rateLimitedCount>=3)return false;
   if(i<combos.length-1)await sleep(rateLimitedCount>before429?900:200*(i+1));
  }
  return false;
 }
 function fail(){
  const err={error:'SlideShare fetch returned no slide images',source:target.toString(),id,canonicalSlug:canonical,route,gone:gone>=3,rateLimited:rateLimitedCount>0,cached:false,count:0,images:[],slides:[],ms:Date.now()-t0,attempts};
  if(cacheKey)CACHE.set(cacheKey,{error:{...err},expires:Date.now()+NEG_TTL});
  return reply(502,err);
 }
 let done=false;
 if(id&&givenSlug)done=await tryMirror('/slideshow/'+givenSlug+'/'+id,'translate-given-slug',3);
 if(!done&&id&&rateLimitedCount<3)done=await tryMirror('/slideshow/'+id,'translate-id-only',6);
 if(!done&&gone>=3)return fail();
 if(!done&&id){canonical=await canonicalSlug(id,givenSlug,attempts);if(canonical&&rateLimitedCount<3)done=await tryMirror('/slideshow/'+canonical+'/'+id,'search-canonical',3);}
 if(!done&&gone<3&&rateLimitedCount<3&&givenSlug){
  const bare=givenSlug.replace(new RegExp('-'+id+'$'),'');
  for(const s of[...new Set([bare+'-'+id,bare+'-pdf'].filter(Boolean))]){if(id&&await tryMirror('/slideshow/'+s+'/'+id,'translate-variant',2)){done=true;break;}}
 }
 if(!best||!best.slides.length)return fail();
 const template=best.slides.reduce((a,b)=>b.width>a.width?b:a,best.slides[0]);
 let want=want0;
 if(want>template.width){const probe=template.url.replace(/-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+want+'.$2');if(!(await headOk(probe)))want=template.width;}
 let seg=segOf(template.url);
 if(want!==template.width)seg=await resolveSegment(template,want);
 let total=Math.min(2000,Math.max(best.total||0,best.parsedMax,best.slides.length));
 let totalVia=best.totalVia;
 if(total<=best.parsedMax){const probed=await probeTotal(template,best.parsedMax,seg);if(probed>total){total=probed;totalVia='probe-pattern';}}
 const byIndex=new Map(best.slides.map(s=>[s.index,s]));
 const slides=[];
 for(let i=1;i<=total;i++){
  const s=byIndex.get(i);
  let url=s?s.url:template.url.replace(/-(\d+)-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+i+'-$2.$3');
  const w=s?s.width:template.width;
  if(w!==want)url=url.replace(/-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+want+'.$2');
  url=withSeg(url,seg);
  slides.push({index:i,width:want,url});
 }
 const finalSlug=bestFinal&&id?slugForId(bestFinal,id):null;
 const usedSlug=finalSlug||canonical||givenSlug;
 if(!canonical)canonical=finalSlug;
 const ms=Date.now()-t0;
 const out={title:best.title,source:target.toString(),canonical:id?'https://www.slideshare.net/slideshow/'+usedSlug+'/'+id:null,canonicalSlug:canonical,usedSlug,id,total,count:slides.length,parsed:best.slides.length,totalVia,route,cached:false,ms,images:slides.map(s=>s.url),slides};
 if(cacheKey)CACHE.set(cacheKey,{out:{...out},expires:Date.now()+TTL});
 if(q.summary)return reply(200,{title:out.title,id,canonicalSlug:canonical,usedSlug,total,count:out.count,parsed:out.parsed,totalVia,route,cached:false,ms,first:slides[0].url,last:slides[slides.length-1].url});
 if(q.debug){out.attempts=attempts;out.fetched=bestUrl;out.finalUrl=bestFinal;out.totalCandidates=best.totalCandidates;out.ogImage=best.ogImage;}
 return reply(200,out,CACHE_HDR);
};

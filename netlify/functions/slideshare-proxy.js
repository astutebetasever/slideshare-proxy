// slideshare-proxy (Netlify): GET /.netlify/functions/slideshare-proxy?url=<slideshare-url>[&width=638][&debug=1]
// 1) Exact deck ID -> DuckDuckGo/Bing search -> canonical slug.
// 2) Fetch canonical URL via Google Translate mirror (direct SlideShare serves
//    a client challenge to cloud IPs), then given slug / direct / regional.
// 3) Total slides from page metadata; generate every image URL from the
//    CDN pattern (works for decks with >100 slides). JSON, CORS: *
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Content-Type':'application/json; charset=utf-8'};
const reply=(s,o,x)=>({statusCode:s,headers:{...CORS,...(x||{})},body:JSON.stringify(o)});
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36';
async function get(u){const r=await fetch(u,{redirect:'follow',headers:{'User-Agent':UA,'Accept':'text/html,application/xhtml+xml','Accept-Language':'en-US,en;q=0.9'}});return{status:r.status,finalUrl:r.url,html:await r.text()};}
function decodeAll(s){let out=s.replace(/&amp;/g,'&');for(let i=0;i<3;i++){try{const d=decodeURIComponent(out);if(d===out)break;out=d;}catch{break;}}return out.replace(/\\u002F/gi,'/').replace(/\\\//g,'/');}
function slugForId(html,id){
 let clean=decodeAll(html);
 // Bing wraps result URLs as u=a1<base64url>; DuckDuckGo as uddg=<encoded>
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
 const words=slug.replace(/-/g,' ');
 const qs=[
  ['duckduckgo','site:slideshare.net/slideshow/ "'+id+'"'],
  ['duckduckgo-lite','slideshare "'+words+'" '+id],
  ['duckduckgo','"'+id+'" slideshare.net/slideshow'],
  ['bing','site:slideshare.net/slideshow/ "'+id+'"'],
  ['bing','slideshare "'+words+'" '+id],
  ['bing','inurl:'+id+' slideshare']
 ];
 for(const[engine,query]of qs){
  const u=engine==='bing'?'https://www.bing.com/search?q='+encodeURIComponent(query):engine==='duckduckgo-lite'?'https://lite.duckduckgo.com/lite/?q='+encodeURIComponent(query):'https://html.duckduckgo.com/html/?q='+encodeURIComponent(query);
  try{const r=await get(u);const s=slugForId(r.html,id);attempts.push({search:engine,query,status:r.status,bytes:r.html.length,slug:s});if(s)return s;}
  catch(e){attempts.push({search:engine,query,error:String((e&&e.message)||e)});}
 }
 return null;
}
function totalFromMetadata(clean,parsedMax){
 const keyed=[
  /"(?:totalSlides|total_slides|slideCount|slidesCount|slides_count|numberOfSlides|numSlides|pageCount|totalPages|total_pages)"\s*:\s*"?(\d{1,4})/gi,
  /(?:data-total-slides|data-slide-count|data-total-pages|total-slides|slide-count)\s*=\s*["'](\d{1,4})/gi,
  /"slides"\s*:\s*\{[^}]{0,200}?"(?:count|total)"\s*:\s*(\d{1,4})/gi
 ];
 const counts=new Map();
 for(const re of keyed){let m;while((m=re.exec(clean))){const n=parseInt(m[1],10);if(n>0&&n<=2000)counts.set(n,(counts.get(n)||0)+1);}}
 if(counts.size){let best=null,bn=-1;for(const[n,c]of counts){if(c>bn||(c===bn&&n>best)){best=n;bn=c;}}return{total:best,via:'keyed-metadata',candidates:[...counts.keys()]};}
 const loose=[...clean.matchAll(/(\d{1,4})\s+(?:slides|pages)\b/gi)].map(m=>parseInt(m[1],10)).filter(n=>n>=parsedMax&&n<=2000);
 if(loose.length){const freq=new Map();for(const n of loose)freq.set(n,(freq.get(n)||0)+1);let best=null,bn=-1;for(const[n,c]of freq){if(c>bn||(c===bn&&n>best)){best=n;bn=c;}}return{total:best,via:'text-metadata',candidates:[...freq.keys()]};}
 return{total:null,via:null,candidates:[]};
}
function parse(html){
 const clean=decodeAll(html);
 const tm=clean.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)||clean.match(/<title[^>]*>([^<]+)<\/title>/i);
 const found=clean.match(/https?:\/\/[^"'\s<>]+?\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s<>]*)?/gi)||[];
 const groups=new Map();
 for(const item of found){const url=item.replace(/[),.;]+$/,'');if(!/slidesharecdn\.com/i.test(url))continue;if(/avatar|logo|sprite/i.test(url))continue;const m=url.match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i);if(!m)continue;const base=m[1],index=parseInt(m[2],10),width=parseInt(m[3],10);if(!groups.has(base))groups.set(base,new Map());const g=groups.get(base);const prev=g.get(index);if(!prev||width>prev.width)g.set(index,{index,width,url});}
 let slides=[];
 for(const g of groups.values()){const arr=[...g.values()].sort((a,b)=>a.index-b.index);if(arr.length>slides.length)slides=arr;}
 const parsedMax=slides.length?Math.max(...slides.map(s=>s.index)):0;
 const meta=totalFromMetadata(clean,parsedMax);
 return{title:tm?tm[1].trim():null,slides,parsedMax,total:meta.total,totalVia:meta.via,totalCandidates:meta.candidates};
}
exports.handler=async(event)=>{
 if(event.httpMethod==='OPTIONS')return{statusCode:204,headers:CORS,body:''};
 const q=event.queryStringParameters||{};const raw=q.url||q.u||'';
 if(!raw)return reply(400,{error:'Missing url parameter',usage:'/.netlify/functions/slideshare-proxy?url=https://www.slideshare.net/slideshow/example/123'});
 let target;try{target=new URL(raw);}catch{return reply(400,{error:'Invalid url'});}
 if(!/(^|\.)slideshare\.net$/i.test(target.hostname))return reply(400,{error:'Only slideshare.net URLs are allowed'});
 const parts=target.pathname.split('/').filter(Boolean);
 const id=(parts.filter(p=>/^\d+$/.test(p)).pop())||null;
 const givenSlug=parts.length>=2?parts[parts.length-(id?2:1)]:'';
 const attempts=[];
 let canonical=null;
 if(id)canonical=await canonicalSlug(id,givenSlug,attempts);
 const slugs=[...new Set([canonical,givenSlug].filter(Boolean))];
 const urls=[];
 for(const s of slugs){if(id)urls.push('https://www-slideshare-net.translate.goog/slideshow/'+s+'/'+id+'?_x_tr_sl=auto&_x_tr_tl=en&_x_tr_hl=en');}
 urls.push(target.toString());
 for(const h of['de.slideshare.net','pt.slideshare.net']){const u=new URL(target.toString());u.hostname=h;urls.push(u.toString());}
 let best=null,bestUrl=null;
 for(const u of[...new Set(urls)]){
  try{const r=await get(u);const p=parse(r.html);attempts.push({url:u,status:r.status,title:p.title,parsed:p.slides.length,parsedMax:p.parsedMax,total:p.total,totalVia:p.totalVia,bytes:r.html.length});
   const score=Math.max(p.total||0,p.parsedMax);
   if(p.slides.length&&(!best||score>Math.max(best.total||0,best.parsedMax))){best=p;bestUrl=u;}
   if(p.slides.length>1&&p.total&&p.total>=p.parsedMax)break;
   if(p.slides.length>1&&!canonical)break;
  }catch(e){attempts.push({url:u,error:String((e&&e.message)||e)});}
 }
 if(!best||!best.slides.length)return reply(502,{error:'SlideShare fetch returned no slide images',source:target.toString(),id,canonicalSlug:canonical,count:0,images:[],slides:[],attempts});
 const want=parseInt(q.width,10)||638;
 const total=Math.min(2000,Math.max(best.total||0,best.parsedMax,best.slides.length));
 const byIndex=new Map(best.slides.map(s=>[s.index,s]));
 const template=best.slides.reduce((a,b)=>b.width>a.width?b:a,best.slides[0]);
 const slides=[];
 for(let i=1;i<=total;i++){
  const s=byIndex.get(i);
  let url=s?s.url:template.url.replace(/-(\d+)-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+i+'-$2.$3');
  const w=s?s.width:template.width;
  if(w<want)url=url.replace(/-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+want+'.$2');
  slides.push({index:i,width:Math.max(w,want),url});
 }
 const out={title:best.title,source:target.toString(),canonical:canonical&&id?'https://www.slideshare.net/slideshow/'+canonical+'/'+id:null,canonicalSlug:canonical,id,total,count:slides.length,parsed:best.slides.length,images:slides.map(s=>s.url),slides};
 if(q.debug){out.attempts=attempts;out.fetched=bestUrl;out.totalVia=best.totalVia;out.totalCandidates=best.totalCandidates;}
 return reply(200,out,{'Cache-Control':'public, max-age=3600, stale-while-revalidate=86400'});
};

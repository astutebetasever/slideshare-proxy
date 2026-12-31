// slideshare-proxy (Netlify): GET /.netlify/functions/slideshare-proxy?url=<slideshare-url>[&width=638]
// Fetches SlideShare HTML, parses slide images, returns JSON. CORS: *
// Direct fetch first; SlideShare often serves a client challenge to cloud IPs,
// so fall back to the Google Translate mirror of the same page, then regional hosts.
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Content-Type':'application/json; charset=utf-8'};
const reply=(s,o,x)=>({statusCode:s,headers:{...CORS,...(x||{})},body:JSON.stringify(o)});
function parse(html){
 const clean=html.replace(/\\u002F/gi,'/').replace(/\\\//g,'/').replace(/&amp;/g,'&');
 const tm=clean.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)||clean.match(/<title[^>]*>([^<]+)<\/title>/i);
 const found=clean.match(/https?:\/\/[^"'\s<>]+?\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s<>]*)?/gi)||[];
 const groups=new Map();
 for(const item of found){const url=item.replace(/[),.;]+$/,'');if(!/slidesharecdn\.com/i.test(url))continue;if(/avatar|logo|sprite/i.test(url))continue;const m=url.match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i);if(!m)continue;const base=m[1],index=parseInt(m[2],10),width=parseInt(m[3],10);if(!groups.has(base))groups.set(base,new Map());const g=groups.get(base);const prev=g.get(index);if(!prev||width>prev.width)g.set(index,{index,width,url});}
 let slides=[];
 for(const g of groups.values()){const arr=[...g.values()].sort((a,b)=>a.index-b.index);if(arr.length>slides.length)slides=arr;}
 return{title:tm?tm[1].trim():null,slides};
}
exports.handler=async(event)=>{
 if(event.httpMethod==='OPTIONS')return{statusCode:204,headers:CORS,body:''};
 const q=event.queryStringParameters||{};const raw=q.url||q.u||'';
 if(!raw)return reply(400,{error:'Missing url parameter',usage:'/.netlify/functions/slideshare-proxy?url=https://www.slideshare.net/slideshow/example/123'});
 let target;try{target=new URL(raw);}catch{return reply(400,{error:'Invalid url'});}
 if(!/(^|\.)slideshare\.net$/i.test(target.hostname))return reply(400,{error:'Only slideshare.net URLs are allowed'});
 const ua='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36';
 const tr=new URL(target.toString());tr.hostname='www-slideshare-net.translate.goog';tr.search='?_x_tr_sl=auto&_x_tr_tl=en&_x_tr_hl=en';
 const urls=[target.toString(),tr.toString()];
 for(const h of['de.slideshare.net','pt.slideshare.net','es.slideshare.net']){const u=new URL(target.toString());u.hostname=h;urls.push(u.toString());}
 const attempts=[];let best=null;
 for(const u of urls){
  try{const r=await fetch(u,{redirect:'follow',headers:{'User-Agent':ua,'Accept':'text/html,application/xhtml+xml','Accept-Language':'en-US,en;q=0.9'}});const html=await r.text();const p=parse(html);attempts.push({url:u,status:r.status,title:p.title,count:p.slides.length,bytes:html.length});if(p.slides.length&&(!best||p.slides.length>best.slides.length))best=p;if(p.slides.length>1)break;}catch(e){attempts.push({url:u,error:String((e&&e.message)||e)});}
 }
 if(!best||!best.slides.length)return reply(502,{error:'SlideShare fetch returned no slide images',source:target.toString(),count:0,images:[],slides:[],attempts});
 const want=parseInt(q.width,10)||638;
 const slides=best.slides.map(s=>s.width<want?{index:s.index,width:want,url:s.url.replace(/-(\d+)\.(jpg|jpeg|png|webp)/i,'-'+want+'.$2')}:s);
 const out={title:best.title,source:target.toString(),count:slides.length,images:slides.map(s=>s.url),slides};
 if(q.debug)out.attempts=attempts;
 return reply(200,out,{'Cache-Control':'public, max-age=3600, stale-while-revalidate=86400'});
};

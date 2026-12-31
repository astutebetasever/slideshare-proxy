// slideshare-proxy (Netlify): GET /.netlify/functions/slideshare-proxy?url=<slideshare-url>
// Fetches SlideShare HTML, parses slide images, returns JSON. CORS: *
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Content-Type':'application/json; charset=utf-8'};
const reply=(statusCode,obj,extra)=>({statusCode,headers:{...CORS,...(extra||{})},body:JSON.stringify(obj)});
function parse(html){
 const clean=html.replace(/\\u002F/gi,'/').replace(/\\\//g,'/').replace(/&amp;/g,'&');
 const tm=clean.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)||clean.match(/<title[^>]*>([^<]+)<\/title>/i);
 const found=clean.match(/https?:\/\/[^"'\s<>]+?\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s<>]*)?/gi)||[];
 const by=new Map();
 for(const item of found){const url=item.replace(/[),.;]+$/,'');if(!/slidesharecdn\.com/i.test(url))continue;if(/avatar|logo|sprite/i.test(url))continue;const m=url.match(/^(.*?)-(\d+)-(\d+)\.(?:jpg|jpeg|png|webp)/i);const key=m?m[1]+'-'+m[2]:url.split('?')[0];const width=m?parseInt(m[3],10):0;const index=m?parseInt(m[2],10):null;const prev=by.get(key);if(!prev||width>prev.width)by.set(key,{index,width,url});}
 const slides=[...by.values()].sort((a,b)=>(a.index||0)-(b.index||0));
 return{title:tm?tm[1].trim():null,slides};
}
exports.handler=async(event)=>{
 if(event.httpMethod==='OPTIONS')return{statusCode:204,headers:CORS,body:''};
 const q=event.queryStringParameters||{};const raw=q.url||q.u||'';
 if(!raw)return reply(400,{error:'Missing url parameter',usage:'/.netlify/functions/slideshare-proxy?url=https://www.slideshare.net/slideshow/example/123'});
 let target;try{target=new URL(raw);}catch{return reply(400,{error:'Invalid url'});}
 if(!/(^|\.)slideshare\.net$/i.test(target.hostname))return reply(400,{error:'Only slideshare.net URLs are allowed'});
 const uas=['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36','Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)','Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)','facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)','Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17 Safari/605.1.15'];
 const hosts=['www.slideshare.net','de.slideshare.net','pt.slideshare.net','es.slideshare.net','fr.slideshare.net'];
 const attempts=[];let best=null;
 for(let i=0;i<hosts.length;i++){
  const u=new URL(target.toString());u.hostname=hosts[i];
  try{
   const r=await fetch(u.toString(),{redirect:'follow',headers:{'User-Agent':uas[i],'Accept':'text/html,application/xhtml+xml','Accept-Language':'en-US,en;q=0.9','Referer':'https://www.google.com/'}});
   const html=await r.text();const p=parse(html);
   attempts.push({host:hosts[i],status:r.status,title:p.title,count:p.slides.length,bytes:html.length});
   if(p.slides.length&&(!best||p.slides.length>best.slides.length))best=p;
   if(p.slides.length>1)break;
  }catch(e){attempts.push({host:hosts[i],error:String((e&&e.message)||e)});}
 }
 if(!best)return reply(502,{error:'SlideShare fetch returned no slide images (upstream client challenge)',source:target.toString(),count:0,images:[],slides:[],attempts});
 const out={title:best.title,source:target.toString(),count:best.slides.length,images:best.slides.map(s=>s.url),slides:best.slides};
 if(q.debug)out.attempts=attempts;
 return reply(200,out,{'Cache-Control':'public, max-age=3600, stale-while-revalidate=86400'});
};

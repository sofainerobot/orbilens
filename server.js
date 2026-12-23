// ORBILENS - Futuristic AI Search Engine
// Zero-dependency Node server: static site + real multi-source search API.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, "public");
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const cache = new Map();
function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return Promise.resolve(hit.v);
  return fn().then((v) => {
    cache.set(key, { t: Date.now(), v });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return v;
  });
}

async function fetchText(url, ms = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9,ar;q=0.8" },
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.text();
  } finally {
    clearTimeout(timer);
  }
}
async function fetchJson(url, ms = 12000) {
  return JSON.parse(await fetchText(url, ms));
}

function stripTags(s) {
  return (s || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/\s+/g, " ")
    .trim();
}
function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; }
}


// Arabic -> English keywords via Wikipedia langlinks + common words
const AR_EN={احمر:"red",أحمر:"red",ازرق:"blue",أزرق:"blue",اخضر:"green",أخضر:"green",اصفر:"yellow",أصفر:"yellow",اسود:"black",أسود:"black",ابيض:"white",أبيض:"white",وردي:"pink",برتقالي:"orange",بنفسجي:"purple",كبير:"big",صغير:"small",جميل:"beautiful",جديد:"new",قط:"cat",كلب:"dog",حصان:"horse",طائر:"bird",سمك:"fish",شجرة:"tree",زهرة:"flower",سيارة:"car",بيت:"house",بحر:"sea",جبل:"mountain",قمر:"moon",شمس:"sun",نجوم:"stars",طفل:"child",رجل:"man",امرأة:"woman",مدينة:"city",طبيعة:"nature",غروب:"sunset",مطر:"rain",ثلج:"snow",نار:"fire",ماء:"water",اكل:"food",طعام:"food",كتاب:"book",هاتف:"phone",كمبيوتر:"computer",روبوت:"robot",فضاء:"space",كرة:"ball",قدم:"football",موقع:"website",قرآني:"quran",قران:"quran",قرآن:"quran",ابحث:"",على:"",اريد:"",أريد:"",كيف:"how",تعلم:"learn",الامن:"security",الأمن:"security",سيبراني:"cyber"};
async function arToEn(q){
  if(!/[\u0600-\u06FF]/.test(q)) return q;
  const words=q.split(/\s+/).filter(Boolean); const out=[];
  for(const w of words){
    const clean=w.replace(/^ال/,"");
    if(AR_EN[w]||AR_EN[clean]){out.push(AR_EN[w]||AR_EN[clean]);continue;}
    try{
      const d=await fetchJson("https://ar.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrlimit=1&prop=langlinks&lllang=en&gsrsearch="+encodeURIComponent(w),6000);
      const pages=Object.values(d.query?.pages||{});
      const en=pages[0]?.langlinks?.[0]?.["*"];
      if(en) out.push(en);
    }catch{}
  }
  return out.join(" ")||q;
}

// ---------- Web search (Bing) ----------
function decodeBingUrl(href) {
  try {
    const u = new URL(href, "https://www.bing.com");
    const enc = u.searchParams.get("u");
    if (enc && enc.startsWith("a1")) {
      return Buffer.from(enc.slice(2), "base64").toString("utf8");
    }
    return href;
  } catch { return href; }
}

async function bingWeb(q, count = 12) {
  const html = await fetchText(
    "https://www.bing.com/search?q=" + encodeURIComponent(q) + "&count=" + count
  );
  const results = [];
  const blocks = html.split(/<li class="b_algo"/).slice(1);
  for (const b of blocks) {
    const a = b.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const url = decodeBingUrl(a[1].replace(/&amp;/g, "&"));
    const title = stripTags(a[2]);
    const p = b.match(/<p[^>]*>([\s\S]*?)<\/p>/);
    const snippet = p ? stripTags(p[1]) : "";
    if (title && url.startsWith("http")) {
      const dm = snippet.match(/(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, \d{4})/);
      results.push({ title, url, source: hostOf(url), snippet, date: dm ? dm[1] : null });
    }
    if (results.length >= count) break;
  }
  return results;
}

// ---------- Wikipedia (AI answer + knowledge) ----------
async function wikipedia(q, lang) {
  const wikiLang = lang === "ar" ? "ar" : "en";
  const api =
    `https://${wikiLang}.wikipedia.org/w/api.php?action=query&format=json` +
    `&generator=search&gsrsearch=${encodeURIComponent(q+" filetype:bitmap")}&gsrlimit=6` +
    `&prop=extracts|pageimages&exintro=1&explaintext=1&exchars=900` +
    `&piprop=thumbnail&pithumbsize=400`;
  const data = await fetchJson(api);
  const pages = Object.values(data?.query?.pages || {}).sort(
    (a, b) => (a.index || 0) - (b.index || 0)
  );
  return pages.map((p) => ({
    title: p.title,
    url: `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, "_"))}`,
    source: wikiLang + ".wikipedia.org",
    snippet: (p.extract || "").slice(0, 420),
    thumb: p.thumbnail?.source || null,
  }));
}



async function tavilyWeb(q,count=12){
  const r=await fetch("https://api.tavily.com/search",{method:"POST",headers:{"Content-Type":"application/json","X-Tavily-Access-Mode":"keyless",...(process.env.TAVILY_API_KEY?{Authorization:"Bearer "+process.env.TAVILY_API_KEY}:{})},body:JSON.stringify({query:q,max_results:count,include_answer:true})});
  const d=await r.json();
  if(!d.results?.length) throw new Error("tavily empty");
  return d.results.map(x=>({title:x.title,url:x.url,source:hostOf(x.url),snippet:stripTags(x.content||"").slice(0,300),thumb:null,date:x.published_date||null}));
}


async function firecrawlWeb(q,count=12){
  const r=await fetch("https://api.firecrawl.dev/v2/search",{method:"POST",headers:{"Content-Type":"application/json",...(process.env.FIRECRAWL_API_KEY?{Authorization:"Bearer "+process.env.FIRECRAWL_API_KEY}:{})},body:JSON.stringify({query:q,limit:count})});
  const d=await r.json(); const arr=d.data?.web||[];
  if(!arr.length) throw new Error("firecrawl empty");
  return arr.map(x=>({title:x.title,url:x.url,source:hostOf(x.url),snippet:stripTags(x.description||"").slice(0,300),thumb:null,date:null}));
}
async function exaWeb(q,count=12){
  if(!process.env.EXA_API_KEY) throw new Error("no exa key");
  const r=await fetch("https://api.exa.ai/search",{method:"POST",headers:{"Content-Type":"application/json","x-api-key":process.env.EXA_API_KEY},body:JSON.stringify({query:q,numResults:count})});
  const d=await r.json(); if(!d.results?.length) throw new Error("exa empty");
  return d.results.map(x=>({title:x.title,url:x.url,source:hostOf(x.url),snippet:stripTags(x.text||"").slice(0,300),thumb:x.image||null,date:x.publishedDate||null}));
}
async function serperWeb(q,count=12){
  if(!process.env.SERPER_API_KEY) throw new Error("no serper key");
  const r=await fetch("https://google.serper.dev/search",{method:"POST",headers:{"Content-Type":"application/json","X-API-KEY":process.env.SERPER_API_KEY},body:JSON.stringify({q,num:count})});
  const d=await r.json(); if(!d.organic?.length) throw new Error("serper empty");
  return d.organic.map(x=>({title:x.title,url:x.link,source:hostOf(x.link),snippet:x.snippet||"",thumb:null,date:x.date||null}));
}
async function allWeb(q,qEn,count=12){
  const settled=await Promise.allSettled([tavilyWeb(q,count),firecrawlWeb(q,count),exaWeb(q,count),serperWeb(q,count)]);
  let out=[]; for(const x of settled) if(x.status==="fulfilled") out=out.concat(x.value);
  if(!out.length) out=await bingWeb(qEn.split(" ").reverse().join(" "),count);
  return out;
}

async function braveWeb(q,count=12){
  const html=await fetchText("https://search.brave.com/search?q="+encodeURIComponent(q));
  const out=[];const seen=new Set();
  const re=/<div class="title search-snippet-title[^"]*" title="([^"]+)"/g;
  let m;
  while((m=re.exec(html))&&out.length<count){
    const before=html.slice(Math.max(0,m.index-3000),m.index);
    const hrefs=[...before.matchAll(/href="(https?:\/\/[^"]+)"/g)];
    const url=(hrefs[hrefs.length-1]?.[1]||"").replace(/&amp;/g,"&");
    if(!url||seen.has(url)||/brave\.com/.test(url))continue; seen.add(url);
    const after=html.slice(m.index,m.index+2500);
    const desc=after.match(/class="content[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    out.push({title:stripTags(m[1]),url,source:hostOf(url),snippet:desc?stripTags(desc[1]).slice(0,300):"",thumb:null,date:null});
  }
  return out;
}

// ---------- Images (Bing Images + Wikimedia Commons fallback) ----------
async function bingImages(q, count = 24) {
  const html = await fetchText(
    "https://www.bing.com/images/search?q=" + encodeURIComponent(q) + "&form=HDRSC2"
  );
  const results = [];
  const seen = new Set();
  const field = (chunk, name) => {
    const m = chunk.match(new RegExp("&quot;" + name + "&quot;:&quot;(.*?)&quot;"));
    return m ? m[1].replace(/\\\//g, "/").replace(/&amp;/g, "&") : "";
  };
  for (const chunk of html.split('class="iusc"').slice(1)) {
    const img = field(chunk, "murl");
    if (!img || seen.has(img)) continue;
    seen.add(img);
    const page = field(chunk, "purl");
    results.push({
      title: stripTags(field(chunk, "t")) || q,
      url: page || img,
      source: hostOf(page || img),
      thumb: field(chunk, "turl") || img,
      image: img,
      snippet: "",
    });
    if (results.length >= count) break;
  }
  return results;
}

async function commonsImages(q, count = 24) {
  const api =
    "https://commons.wikimedia.org/w/api.php?action=query&format=json" +
    `&generator=search&gsrsearch=${encodeURIComponent(q+" filetype:bitmap")}&gsrnamespace=6&gsrlimit=${count}` +
    "&prop=imageinfo&iiprop=url&iiurlwidth=500";
  const data = await fetchJson(api);
  const pages = Object.values(data?.query?.pages || {}).sort(
    (a, b) => (a.index || 0) - (b.index || 0)
  );
  return pages
    .filter((p) => p.imageinfo?.[0]?.thumburl)
    .map((p) => ({
      title: p.title.replace(/^File:/, "").replace(/\.[a-z0-9]+$/i, ""),
      url: p.imageinfo[0].descriptionurl,
      source: "commons.wikimedia.org",
      thumb: p.imageinfo[0].thumburl,
      image: p.imageinfo[0].url,
      snippet: "",
    }));
}

async function wikiImages(q, lang, count = 24) {
  const wikiLang = lang === "ar" ? "ar" : "en";
  const api =
    `https://${wikiLang}.wikipedia.org/w/api.php?action=query&format=json` +
    `&generator=search&gsrsearch=${encodeURIComponent(q+" filetype:bitmap")}&gsrlimit=50` +
    "&prop=pageimages&piprop=thumbnail|original&pithumbsize=500";
  const data = await fetchJson(api);
  const pages = Object.values(data?.query?.pages || {}).sort(
    (a, b) => (a.index || 0) - (b.index || 0)
  );
  return pages
    .filter((p) => p.thumbnail?.source)
    .map((p) => ({
      title: p.title,
      url: `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, "_"))}`,
      source: wikiLang + ".wikipedia.org",
      thumb: p.thumbnail.source,
      image: p.original?.source || p.thumbnail.source,
      snippet: "",
    }));
}

// ---------- Videos (YouTube) ----------
async function youtubeVideos(q, count = 18) {
  const html = await fetchText(
    "https://www.youtube.com/results?search_query=" + encodeURIComponent(q)
  );
  const results = [];
  const seen = new Set();
  const re =
    /"videoRenderer":\{"videoId":"([\w-]{6,})","thumbnail":\{"thumbnails":\[\{"url":"([^"]+)".*?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"\}.*?"ownerText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/g;
  let m;
  const unesc = (s) => {
    try { return JSON.parse('"' + s + '"'); } catch { return s; }
  };
  while ((m = re.exec(html)) && results.length < count) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    results.push({
      title: unesc(m[3]),
      url: "https://www.youtube.com/watch?v=" + m[1],
      source: unesc(m[4]) || "YouTube",
      thumb: m[2].replace(/\\u0026/g, "&"),
      snippet: "",
    });
  }
  if (!results.length) {
    const re2 = /"videoId":"([\w-]{11})"/g;
    while ((m = re2.exec(html)) && results.length < count) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      results.push({
        title: q,
        url: "https://www.youtube.com/watch?v=" + m[1],
        source: "YouTube",
        thumb: `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg`,
        snippet: "",
      });
    }
  }
  return results;
}

// ---------- Files (Internet Archive + PDF web results) ----------
async function archiveFiles(q, count = 12) {
  const api =
    "https://archive.org/advancedsearch.php?q=" +
      encodeURIComponent("title:(" + q + ") AND mediatype:texts") +
    "&fl[]=identifier&fl[]=title&fl[]=description&fl[]=mediatype&fl[]=downloads&fl[]=date" +
    `&sort[]=downloads+desc&rows=${count}&page=1&output=json`;
  const data = await fetchJson(api);
  const docs = data?.response?.docs || [];
  return docs.map((d) => ({
    title: Array.isArray(d.title) ? d.title[0] : d.title || d.identifier,
    url: "https://archive.org/details/" + d.identifier,
    source: "archive.org · " + (d.mediatype || "file"),
    snippet: stripTags(Array.isArray(d.description) ? d.description[0] : d.description || "").slice(0, 300),
    thumb: "https://archive.org/services/img/" + d.identifier,
    date: d.date ? String(d.date).slice(0, 10) : null,
  }));
}

// ---------- Code (GitHub repositories) ----------
async function githubCode(q, count = 14) {
  const data = await fetchJson(
    "https://api.github.com/search/repositories?q=" +
      encodeURIComponent(q) + "&per_page=" + count + "&sort=stars"
  );
  return (data.items || []).map((r) => ({
    title: r.full_name,
    url: r.html_url,
    source: "github.com" + (r.language ? " · " + r.language : ""),
    snippet: (r.description || "") +
      (r.stargazers_count ? `  ★ ${r.stargazers_count.toLocaleString()}` : ""),
    thumb: r.owner?.avatar_url || null,
    date: r.updated_at ? r.updated_at.slice(0, 10) : null,
  }));
}


function learnGuide(q){
  if(!/كيف|اتعلم|أتعلم|تعلم|شرح|من الصفر|how to learn|learn/i.test(q)) return null;
  const topic=q.replace(/كيف|اتعلم|أتعلم|تعلم|شرح|من الصفر|how to learn|learn/gi,"").trim()||q;
  const ar=/[\u0600-\u06FF]/.test(q);
  const text=ar?
`خطة تعلّم ${topic} من الصفر:\n1) الأساسيات: افهم المفاهيم الأولى والمصطلحات، وابدأ بمصدر واحد للمبتدئين دون تشتيت.\n2) التطبيق: طبّق كل درس عمليًا في نفس اليوم، ولا تنتقل لما بعده قبل إتقانه.\n3) المشاريع الصغيرة: ابنِ مشاريع بسيطة تجمع ما تعلمته.\n4) المستوى المتوسط: تعمّق في المواضيع الفرعية وحلّ تمارين وتحديات.\n5) الاحتراف: مشاريع حقيقية، متابعة آخر التطورات، والمشاركة في مجتمع المجال.\nنصيحة: ساعة يوميًا بانتظام أفضل من ساعات متقطعة. المصادر والنتائج أسفله مرتبة لتبدأ منها.`:
`Learn ${topic} from zero:\n1) Basics first: core concepts and terms from one beginner source.\n2) Practice daily: apply every lesson the same day.\n3) Small projects combining what you learned.\n4) Intermediate topics + exercises/challenges.\n5) Real projects, stay updated, join the community.\nOne focused hour daily beats irregular marathons. Start with the sources below.`;
  return {text, sourceTitle:"ORBILENS Guide", sourceUrl:""};
}


async function aiAnswer(q,lang,ctx=""){
  const sys="You are ORBILENS AI. Answer clearly and helpfully in the same language as the user. If asked how to learn something, give a step-by-step plan from zero.";
  try{
    if(process.env.GROQ_API_KEY){
      const r=await fetch("https://api.groq.com/openai/v1/chat/completions",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+process.env.GROQ_API_KEY},body:JSON.stringify({model:"openai/gpt-oss-120b",messages:[{role:"system",content:sys},{role:"user",content:q+(ctx?"\n\nSources:\n"+ctx+"\nAnswer using sources, correct only, no markdown **.":"")}]})});
      const d=await r.json(); const t=d.choices?.[0]?.message?.content; if(t) return {text:t.replace(/\*\*/g,""),sourceTitle:"ORBILENS AI",sourceUrl:""};
    }
  }catch{}
  try{
    const r=await fetch("https://text.pollinations.ai/openai",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:"openai",messages:[{role:"system",content:sys},{role:"user",content:q}]})});
    const d=await r.json(); const t=d.choices?.[0]?.message?.content; if(t) return {text:t,sourceTitle:"ORBILENS AI",sourceUrl:""};
  }catch{}
  return null;
}

// ---------- AI answer (extractive, from live sources) ----------
function buildAnswer(q, wiki, web) {
  const top = wiki.find((w) => w.snippet && w.snippet.length > 120);
  if (top) {
    const sentences = top.snippet.split(/(?<=[.!؟])\s+/).slice(0, 4).join(" ");
    return { text: sentences, sourceTitle: top.title, sourceUrl: top.url };
  }
  const snippets = web.filter((w) => w.snippet).slice(0, 3);
  if (snippets.length) {
    const clean = (x) => x
      .replace(/^.*?\b(?:hours?|days?|weeks?|months?) ago\b[^A-Za-z\u0600-\u06FF]*/i, "")
      .replace(/^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, \d{4}\s*\S?\s*/i, "")
      .trim();
    return {
      text: snippets.map((s) => clean(s.snippet)).join(" "),
      sourceTitle: snippets[0].title,
      sourceUrl: snippets[0].url,
    };
  }
  return null;
}

async function doSearch(type, q, lang) {
  const key = type + "|" + lang + "|" + q.toLowerCase();
  return cached(key, 5 * 60 * 1000, async () => {
    const safe = (p) => p.catch(() => []);
    let results = [], answer = null;

    const qEn = await arToEn(q);
    if (type === "images") {
      results = await safe(commonsImages(qEn));
      if (results.length < 8) {
        results = results.concat(await safe(wikiImages(qEn, "en")));
      }
      if (results.length < 8) {
        const words = qEn.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
        const bing = (await safe(bingImages(qEn))).filter((r) =>
          words.some((w) => (r.title + " " + r.url).toLowerCase().includes(w))
        );
        results = results.concat(bing.length?bing:await safe(bingImages(qEn)));
      }
    } else if (type === "videos") {
      results = await safe(youtubeVideos(qEn));
    } else if (type === "files") {
      const [arch, pdfs] = await Promise.all([
        safe(archiveFiles(q)),
        safe(bingWeb(q + " filetype:pdf", 8)),
      ]);
      results = arch.concat(pdfs);
    } else if (type === "code") {
      results = await safe(githubCode(q));
      if (!results.length) results = await safe(bingWeb(q + " github code", 10));
    } else if (type === "ai") {
      const [wiki, web] = await Promise.all([
        safe(wikipedia(q, lang)),
        safe(allWeb(q,qEn,10)),
      ]);
      answer = learnGuide(q) || await aiAnswer(q,lang,(wiki.concat(web)).slice(0,5).map(r=>r.title+": "+(r.snippet||"")).join("\n")) || buildAnswer(q, wiki, web);
      results = wiki.concat(web);
    } else {
      // web: Bing results + knowledge card from Wikipedia
      const [web, wiki] = await Promise.all([
        safe(allWeb(q,qEn,12)),
        safe(wikipedia(q, lang)),
      ]);
      answer = learnGuide(q) || await aiAnswer(q,lang,(wiki.concat(web)).slice(0,5).map(r=>r.title+": "+(r.snippet||"")).join("\n")) || buildAnswer(q, wiki, web);
      results = /[\u0600-\u06FF]/.test(q) && wiki.length ? wiki.concat(web) : (web.length ? web : wiki);
    }

    // relevance filter: keep results matching query words
    const qwords=(qEn+" "+q).toLowerCase().split(/\s+/).filter(w=>w.length>2);
    if(qwords.length && type!=="images"){
      const scored=results.map(r=>({r,s:qwords.filter(w=>(r.title+" "+(r.snippet||"")).toLowerCase().includes(w)).length}));
      const good=scored.filter(x=>x.s>0).sort((a,b)=>b.s-a.s).map(x=>x.r);
      if(good.length>=3) results=good;
    }
    // de-duplicate by URL
    const seen = new Set();
    results = results.filter((r) => {
      if (!r.url || seen.has(r.url)) return false;
      seen.add(r.url);
      return true;
    });

    return { type, query: q, answer, results, count: results.length };
  });
}

// ---------- HTTP server ----------
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");

  if (u.pathname === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, app: "ORBILENS" }));
  }

  if (u.pathname === "/api/search") {
    const q = (u.searchParams.get("q") || "").trim().slice(0, 300);
    const type = ["web", "ai", "images", "videos", "files", "code"].includes(
      u.searchParams.get("type")
    ) ? u.searchParams.get("type") : "web";
    const lang = u.searchParams.get("lang") === "ar" ? "ar" : "en";
    if (!q) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "empty query" }));
    }
    try {
      const data = await doSearch(type, q, lang);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify(data));
    } catch (e) {
      res.writeHead(502, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "search failed", detail: String(e.message || e) }));
    }
  }

  // static files
  let file = u.pathname === "/" ? "/index.html" : u.pathname;
  const full = path.normalize(path.join(PUBLIC, file));
  if (!full.startsWith(PUBLIC)) {
    res.writeHead(403); return res.end("Forbidden");
  }
  fs.readFile(full, (err, buf) => {
    if (err) {
      // SPA fallback
      return fs.readFile(path.join(PUBLIC, "index.html"), (e2, b2) => {
        if (e2) { res.writeHead(404); return res.end("Not found"); }
        res.writeHead(200, { "Content-Type": MIME[".html"] });
        res.end(b2);
      });
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(full)] || "application/octet-stream",
      "Cache-Control": file.startsWith("/assets/") ? "public, max-age=86400" : "no-cache",
    });
    res.end(buf);
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log("ORBILENS listening on " + PORT));
}
module.exports = { doSearch };

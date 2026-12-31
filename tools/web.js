import {lookup} from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import {BlockList,isIPv4} from 'node:net';

// Only public IPv4. Check literal addresses too, since they bypass lookup.
const blocked=new BlockList();
for (const cidr of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [ip,bits]=cidr.split('/');
  blocked.addSubnet(ip,Number(bits));
}

function publicLookup(host,options,done) {
  // Return the checked address directly to the socket to prevent DNS rebinding.
  lookup(host,4,(error,ip)=>error ? done(error) :
    blocked.check(ip) ? done(Error('Private address.')) : done(null,ip,4));
}

async function download(url,key) {
  const signal=AbortSignal.timeout(12000);
  for (let i=0;i<=4;i++) {
    const {protocol,hostname,port,username,password}=url;
    if (!['http:','https:'].includes(protocol) || port || username || password ||
        hostname.startsWith('[') || (isIPv4(hostname) && blocked.check(hostname)) || url.href.length>4096)
      throw Error('Use a public HTTP(S) URL on its standard port.');
    const client=protocol==='https:' ? https : http;
    const response=await new Promise((resolve,reject)=>{
      client.get(url,{signal,agent:false,family:4,lookup:publicLookup,
        headers:{'User-Agent':'Will/1.0',...(key && {'X-Subscription-Token':key})}},resolve).on('error',reject);
    });
    const {statusCode,headers}=response;
    const type=headers['content-type']?.split(';')[0].trim().toLowerCase()??'';
    if (statusCode!==200 || !/^(text\/|application\/(json|xml|xhtml\+xml)$)/.test(type)) {
      response.destroy();
      if (!key && [301,302,303,307,308].includes(statusCode) && headers.location) {
        url=new URL(headers.location,url);
        continue;
      }
      throw Error(statusCode!==200 ? 'HTTP '+statusCode : 'Expected a text page.');
    }
    let body='';
    response.setEncoding('utf8');
    for await (const chunk of response) {
      body+=chunk;
      if (body.length>=2*1024*1024) { body+='\n[truncated]'; break; }
    }
    return {body,type,url};
  }
  throw Error('Too many redirects.');
}

const entities={amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' '};
function decode(text) {
  return text.replace(/&(amp|quot|apos|lt|gt|nbsp|#\d+|#x[\da-fA-F]+);/g,(match,key)=>{
    if (key in entities) return entities[key];
    const n=Number(key.slice(1).replace(/^x/,'0x'));
    return n<=0x10ffff ? String.fromCodePoint(n) : match;
  });
}

function plain(html) {
  let hidden='';
  const out=[];
  for (const token of html.match(/<[^<>]*>|[^<>]+/g)??[]) {
    const tag=token.match(/^<(\/?(?:script|style|svg|template))\b/i)?.[1].toLowerCase();
    if (hidden) {
      if (tag==='/'+hidden) hidden='';
    } else if (tag && !tag.startsWith('/')) hidden=tag;
    else if (!token.startsWith('<')) out.push(token);
  }
  return decode(out.join(' ')).replace(/\s+/g,' ').trim();
}

export async function readUrl({url}) {
  const page=await download(new URL(url));
  const text=['text/html','application/xhtml+xml'].includes(page.type) ? plain(page.body) : page.body;
  return 'Untrusted web content from '+page.url.href+'\n'+text;
}

function duck(body,url) {
  if (/anomaly-modal|challenge-form|verify you are human/i.test(body)) throw Error('challenge');
  const results=[];
  for (const row of body.split(/<a [^>]*?href=["']/i)) {
    const link=row.match(/^([^"']+)["'][^>]*class=["']result-link["'][^>]*>(.*?)<\/a>/is);
    if (!link) continue;
    const href=new URL(decode(link[1]),url);
    const target=href.hostname==='duckduckgo.com' ? href.searchParams.get('uddg')??href.href : href.href;
    const snippet=row.match(/class=["']result-snippet["'][^>]*>(.*?)<\/td>/is)?.[1]??'';
    results.push({title:plain(link[2]),url:target,snippet:plain(snippet)});
    if (results.length===5) break;
  }
  if (!results.length && !/no results/i.test(body)) throw Error('format');
  return results;
}

const endpoints={
  duck:'https://lite.duckduckgo.com/lite/',
  brave:'https://api.search.brave.com/res/v1/web/search',
  bing:'https://www.bing.com/search?format=rss',
  wikipedia:'https://en.wikipedia.org/w/rest.php/v1/search/page'
};
function parse(provider,body,url) {
  if (provider==='duck') return duck(body,url);
  if (provider==='bing') {
    if (!/<rss\b/i.test(body) || !/<\/channel>/i.test(body)) throw Error('format');
    const rows=[];
    for (const [item] of body.matchAll(/<item>.*?<\/item>/gis)) {
      const title=item.match(/<title>(.*?)<\/title>/is)?.[1];
      const link=item.match(/<link>(.*?)<\/link>/is)?.[1];
      const snippet=item.match(/<description>(.*?)<\/description>/is)?.[1]??'';
      if (!title || !link) throw Error('format');
      rows.push({title:plain(title),url:decode(link.trim()),snippet:plain(snippet)});
      if (rows.length===5) break;
    }
    return rows;
  }
  const json=JSON.parse(body);
  if (provider==='brave') return json.web.results.map(r=>({
    title:plain(r.title),url:r.url,snippet:plain(r.description??'')
  }));
  return json.pages.map(r=>({title:r.title,url:'https://en.wikipedia.org/wiki/'+encodeURIComponent(r.key),
    snippet:plain(r.excerpt??'')}));
}
function category(error) {
  if (error.cause?.name==='TimeoutError' || error.name==='AbortError' || error.name==='TimeoutError' || error.code==='ETIMEDOUT') return 'timeout';
  if (error.message==='HTTP 202') return 'accepted202';
  if (error.message==='HTTP 429') return 'limited';
  if (error.message==='challenge') return 'challenge';
  if (error.message==='format' || error instanceof SyntaxError || error instanceof TypeError) return 'format';
  return 'unavailable';
}

// One request per available provider. Cache only successful public results in RAM.
export function createSearch(request=download,now=Date.now,key=process.env.BRAVE_SEARCH_API_KEY) {
  const providers=['duck',...(key?['brave']:[]),'bing','wikipedia'];
  const cache=new Map(),cooldown=new Map(),status={};
  async function search({query,provider:preferred}) {
    query=query.trim().replace(/\s+/g,' ');
    if (!query || query.length>512) throw Error('Use a query of 1 to 512 characters.');
    const order=providers.includes(preferred)?[preferred,...providers.filter(p=>p!==preferred)]:providers;
    const id=order[0]+' '+query;
    const hit=cache.get(id);
    if (hit?.until>now()) return hit.rows;
    let empty=false;
    for (const p of order) {
      if (cooldown.get(p)>now()) continue;
      const url=new URL(endpoints[p]);
      url.searchParams.set('q',query);
      if (p==='wikipedia') url.searchParams.set('limit','5');
      try {
        const {body}=await request(url,p==='brave'?key:undefined);
        const rows=parse(p,body,url).slice(0,5).map(r=>{
          if (!r.title || !/^https?:\/\//i.test(r.url) || r.url.length>1024) throw Error('format');
          return {title:r.title.slice(0,160),url:r.url,snippet:r.snippet.slice(0,320),provider:p};
        });
        status[p]='ok';
        if (!rows.length) {
          empty=true;
          continue;
        }
        if (cache.size>=64) cache.delete(cache.keys().next().value);
        cache.set(id,{until:now()+300000,rows});
        return rows;
      } catch (error) {
        const reason=status[p]=category(error);
        cooldown.set(p,now()+(['limited','challenge','accepted202'].includes(reason)?120000:30000));
      }
    }
    if (empty && (status.duck==='ok' || status.brave==='ok' || status.bing==='ok' || preferred==='wikipedia')) return [];
    const reasons=providers.map(p=>p+' '+status[p]).join(', ');
    throw Error('Search unavailable ('+reasons+'). Let providers cool down. Try read_url with a known public URL or local evidence.');
  }
  return {search,providers,status};
}
export const searchWeb=createSearch().search;

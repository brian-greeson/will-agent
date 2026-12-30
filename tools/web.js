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

async function download(url) {
  const signal=AbortSignal.timeout(12000);
  for (let i=0;i<=4;i++) {
    const {protocol,hostname,port,username,password}=url;
    if (!['http:','https:'].includes(protocol) || port || username || password ||
        hostname.startsWith('[') || (isIPv4(hostname) && blocked.check(hostname)) || url.href.length>4096)
      throw Error('Use a public HTTP(S) URL on its standard port.');
    const client=protocol==='https:' ? https : http;
    const response=await new Promise((resolve,reject)=>{
      client.get(url,{signal,agent:false,family:4,lookup:publicLookup,
        headers:{'User-Agent':'Will/1.0'}},resolve).on('error',reject);
    });
    const {statusCode,headers}=response;
    const type=headers['content-type']?.split(';')[0].trim().toLowerCase()??'';
    if (statusCode!==200 || !/^(text\/|application\/(json|xml|xhtml\+xml)$)/.test(type)) {
      response.destroy();
      if ([301,302,303,307,308].includes(statusCode) && headers.location) {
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

export async function searchWeb({query}) {
  if (!query.trim() || query.length>512) throw Error('Use a query of 1 to 512 characters.');
  const url=new URL('https://lite.duckduckgo.com/lite/');
  url.searchParams.set('q',query.trim());
  const {body}=await download(url);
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
  if (!results.length && !/no results/i.test(body)) throw Error('Search unavailable. Try again later.');
  return results;
}

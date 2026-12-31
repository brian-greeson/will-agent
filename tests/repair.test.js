import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {cpSync,mkdtempSync,rmSync,writeFileSync,readFileSync,symlinkSync,linkSync} from 'node:fs';
import {createSearch,readUrl} from '../tools/web.js';
import {createTools,executeTool} from '../tools.js';
import {openMemory} from '../memory.js';
import {createSelf} from '../self.js';
import {think} from '../cognition.js';
import {exploration} from '../tools/explore.js';
import {model} from '../inference.js';

const wiki={body:JSON.stringify({pages:[{key:'Boolean_algebra',title:'Boolean algebra',excerpt:'<b>Logic</b>'}]})};
const duck={body:'<a href="https://example.org/" class="result-link">Example</a><td class="result-snippet">Information</td>'};
const run={action:'run',project:'logic',program:'A B AND',variables:{A:true,B:false},expected:0,steps:1,confidence:1};
const call=(name,args)=>({id:'test',function:{name,arguments:JSON.stringify(args)}});
function dir(t) {
  const root=mkdtempSync(join(tmpdir(),'will-repair-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
function fixture(t,search) {
  const memory=openMemory(':memory:',5);
  t.after(()=>memory.close());
  const self=createSelf(dir(t),{identity:'Will',behaviors:'Explore'});
  const {tools}=createTools(memory,()=>{},self,{search});
  const act=async (name,args)=>{
    const c=call(name,args);
    const result=await executeTool(tools,c);
    const metrics=memory.drives.complete({recalled:[]},{tool_calls:[c]},[result]);
    return {content:result.content,metrics};
  };
  return {memory,self,tools,act};
}

test('202 fallback, cooldown, cache, direct reading boundaries and recovery',async t=>{
  let now=0;
  const hosts=[];
  const search=createSearch(async url=>{
    hosts.push(url.hostname);
    if (hosts.length===1) throw Error('HTTP 202');
    if (url.hostname==='www.bing.com') throw Error('HTTP 429');
    return url.hostname==='en.wikipedia.org'?wiki:duck;
  },()=>now,'');
  const {act}=fixture(t,search);
  const {content,metrics}=await act('search_web',{query:'logic'});
  assert.equal(metrics.duck,'accepted202');
  assert.equal(metrics.wikipedia,'ok');
  assert.equal(metrics.searchSuccess,1);
  assert.equal(JSON.parse(content)[0].snippet,'Logic');
  await act('search_web',{query:'logic'});
  await act('search_web',{query:'another'});
  assert.deepEqual(hosts,['lite.duckduckgo.com','www.bing.com','en.wikipedia.org','en.wikipedia.org']);
  now=121000;
  assert.equal((await search.search({query:'new'}))[0].provider,'duck');
  now=301000;
  assert.equal((await search.search({query:'logic'}))[0].provider,'duck');
  for (const url of ['http://127.0.0.1','http://169.254.169.254','file:///tmp/file','http://[::1]','https://name:secret@example.org'])
    await assert.rejects(readUrl({url}),/public HTTP/);
});

test('challenge, malformed HTML, timeout, rate limit and optional Brave credential routing',async()=>{
  for (const [response,reason] of [['challenge-form','challenge'],['unknown','format'],[Error('HTTP 429'),'limited'],[new DOMException('late','TimeoutError'),'timeout']]) {
    const requests=[];
    const s=createSearch(async (url,key)=>{
      requests.push([url.hostname,key]);
      if (requests.length===1) {
        if (typeof response==='string') return {body:response};
        throw response;
      }
      return {body:JSON.stringify({web:{results:[{title:'Public',url:'https://example.org'}]}})};
    },Date.now,'fixture');
    assert.equal((await s.search({query:'testing'}))[0].provider,'brave');
    assert.equal(s.status.duck,reason);
    assert.deepEqual(requests,[['lite.duckduckgo.com',undefined],['api.search.brave.com','fixture']]);
  }
});

test('failed searches and invalid lab calls produce no evidence, repeats pause, corrected call succeeds',async t=>{
  let attempts=0;
  const {act}=fixture(t,createSearch(async()=>{attempts++;throw Error('HTTP 429')},Date.now,''));
  const failed=await act('search_web',{query:'example'});
  assert.match(failed.content,/read_url/);
  assert.equal(failed.metrics.novelty,0);
  assert.match((await act('search_web',{query:'example'})).content,/paused/);
  await act('search_web',{query:'new'});
  assert.equal(attempts,3);
  for (const program of ['1 >','0 AND','NOT','1 0 + +','1 0 /','foo 1 +','1 1 0 AND']) {
    const bad=await act('lab',{...run,program});
    assert.match(bad.content,/^Tool error/);
    assert.equal(bad.metrics.relief,0);
  }
  assert.match((await act('lab',{...run,program:'1 >'})).content,/paused/);
  const valid=await act('lab',{action:'validate',program:'x 2 *'});
  assert.equal(valid.metrics.labInvalid,7);
  assert.equal(valid.metrics.labStreak,0);
  assert.equal(valid.metrics.lastExperiment,undefined);
  assert.equal((await act('lab',{action:'history'})).content,'[]');
  const result=await act('lab',run);
  assert.equal(JSON.parse(result.content).matched,true);
  assert.equal(result.metrics.lastExperiment,result.metrics.cycle);
  assert.equal(JSON.parse((await act('lab',{action:'run',id:1,confidence:1,expected:0})).content).actual,0);
});

test('Boolean truth tables, comparisons and bounded named variables',async t=>{
  const {act}=fixture(t);
  for (const [op,expected] of Object.entries({AND:'0001',OR:'0111',XOR:'0110',IMPLIES:'1101','==':'1001','!=':'0110','<=':'1101','>=':'1011'})) {
    for (let i=0;i<4;i++) {
      const {content}=await act('lab',{...run,variables:{A:i>=2,B:i%2},program:'A B '+op,expected:+expected[i]});
      assert.equal(JSON.parse(content).matched,true,op+i);
    }
  }
  assert.equal(JSON.parse((await act('lab',{...run,program:'A NOT'})).content).actual,0);
  for (const variables of [{x:1},{A:'true'},null,[],{AND:0},{A:{}}])
    assert.match((await act('lab',{...run,variables})).content,/^Tool error/);
});

test('autonomous recovery receives guidance, corrects the expression and preserves attention',async t=>{
  const {memory,self,tools}=fixture(t);
  const controller=new AbortController();
  memory.setState('attention','My question');
  let cycle=0;
  await think({memory,self,tools,signal:controller.signal,takeInput:()=>undefined,
    advance(){if (++cycle===2) controller.abort();},
    async infer(messages) {
      assert.match(messages[0].content,/repair your own code/);
      if (cycle) assert.ok(messages.some(m=>m.role==='tool' && /Missing operand/.test(m.content)));
      return {message:{role:'assistant',tool_calls:[call('lab',cycle?run:{...run,program:'1 >'})]}};
    }});
  assert.equal(memory.drives.metrics().lastExperiment,2);
  assert.equal(memory.inspect().state.attention,'My question');
});

test('project and data edits, undo, syntax rejection, self switch and path confinement',async t=>{
  let enabled=true;
  const root=dir(t),data=dir(t),outside=dir(t);
  const tools=exploration(root,{data,enabled:()=>enabled});
  const edit=tools.find(t=>t.name==='edit_file').execute;
  const args={action:'write',path:'example.js',content:'export const n=3;'};
  await edit(args);
  await assert.rejects(edit({...args,content:'export const =;'}),/Syntax/);
  assert.equal(readFileSync(join(root,args.path),'utf8'),args.content);
  await edit({...args,action:'delete'});
  await edit({...args,action:'undo'});
  assert.equal(readFileSync(join(root,args.path),'utf8'),args.content);
  await edit({root:'data',action:'mkdir',path:'notes'});
  await edit({...args,root:'data',path:'notes/custom.ext'});
  assert.equal(readFileSync(join(data,'notes/custom.ext'),'utf8'),args.content);
  writeFileSync(join(outside,'private'),'outside');
  symlinkSync(outside,join(root,'link'));
  linkSync(join(outside,'private'),join(root,'hard'));
  for (const path of ['link/private','hard','../outside','/tmp/escape','will.sqlite','will.sqlite-wal','snapshots/s','personality/identity.md','behaviors/core.md','.git/config','.env'])
    await assert.rejects(edit({...args,path}));
  assert.equal(readFileSync(join(outside,'private'),'utf8'),'outside');
  enabled=false;
  await assert.rejects(edit(args),/disabled/);
});

test('self-edit actually changes loaded lab code, undo restores it with memory and previous runs intact',async t=>{
  const root=dir(t);
  for (const name of ['reload.js','cognition.js','tools.js','inference.js','tools','package.json'])
    cpSync(join(import.meta.dirname,'..',name),join(root,name),{recursive:true});
  const {loadRevision}=await import(join(root,'reload.js'));
  const {memory,self}=fixture(t);
  memory.remember('Keep this');
  let requested=false;
  const load=async()=> (await loadRevision(model)).createTools(memory,()=>{},self,{reload(){requested=true}}).tools;
  let tools=await load();
  const invoke=async(name,args)=>(await executeTool(tools,call(name,args))).content;
  assert.equal(JSON.parse(await invoke('lab',run)).actual,0);
  const path='tools/lab.js';
  assert.match(await invoke('edit_file',{path,action:'replace',match:'return run;',content:'return {...run,verified:true};'}),/Match must occur/);
  await invoke('edit_file',{path,action:'replace',match:'    persist();\n    return run;',content:'    persist();\n    return {...run,verified:true};'});
  await invoke('reload_tools',{});
  assert.equal(requested,true);
  tools=await load();
  assert.equal(JSON.parse(await invoke('lab',run)).verified,true);
  await invoke('edit_file',{path,action:'undo'});
  tools=await load();
  assert.equal(JSON.parse(await invoke('lab',run)).verified,undefined);
  assert.equal(JSON.parse(await invoke('lab',{action:'history'})).length,3);
  assert.equal(memory.count(),1);
  assert.deepEqual(self.active(),{identity:'Will',behaviors:'Explore'});
});

test('general web fallback returns five decoded RSS results, rejects challenge pages and uses Wikipedia last',async()=>{
  const item='<item><title>A &amp; B</title><link>https://example.org/?a=1&amp;b=2</link><description>Research</description></item>';
  const s=createSearch(async url=>{
    if (url.hostname==='lite.duckduckgo.com') throw Error('HTTP 202');
    if (url.hostname==='en.wikipedia.org') return wiki;
    assert.equal(url.searchParams.get('format'),'rss');
    return {body:url.searchParams.get('q')==='first'?'<rss><channel>'+item.repeat(7)+'</channel></rss>':'<html>verify</html>'};
  },Date.now,'');
  const rows=await s.search({query:'first'});
  assert.equal(rows.length,5);
  assert.deepEqual(rows[0],{title:'A & B',url:'https://example.org/?a=1&b=2',snippet:'Research',provider:'bing'});
  assert.equal((await s.search({query:'second'}))[0].provider,'wikipedia');
  assert.equal(s.status.bing,'format');
});

test('reflection follows lab failures across unrelated calls, defers to Brian and resets on success',async t=>{
  const {memory,self,tools,act}=fixture(t);
  const saved=memory.remember('A tentative idea about logic');
  for (let i=0;i<2;i++) await act('lab',{...run,program:'bad'+i});
  const controller=new AbortController();
  const turns=[
    [0,'lab'],[3,'recall'],[0,'lab'],[4,'lab'],[0,'recall',true],
    [5,'lab'],[6,'lab'],[7,'lab'],[8,'success'],[0,'recall']
  ];
  let i=0;
  await think({memory,self,tools,signal:controller.signal,
    takeInput:()=>turns[i][2]?{content:'Hi'}:undefined,
    advance(){if (++i===turns.length) controller.abort();},
    async infer(messages) {
      const [n,action]=turns[i];
      const prompt=messages[0].content;
      assert.equal(prompt.match(/lab failed (\d+) times in a row/)?.[1]??'0',String(n));
      assert.equal(prompt.includes('Challenge your assumptions'),n>=5);
      assert.equal(prompt.includes('verify its ID with recall'),n>=5);
      assert.equal(prompt.includes('seeking outside information'),n>=8);
      const next=action==='recall'?call('recall',{id:saved.id}):
        call('lab',action==='success'?run:{...run,program:'invalid'+i});
      return {message:{role:'assistant',tool_calls:[next]}};
    }});
  assert.equal(memory.get(saved.id).content,saved.content);
  assert.equal(memory.drives.health.labStreak,0);
});

test('search failures suggest a public reference without repeating a stale reminder',async()=>{
  const {failureReflection}=await import('../tools/health.js');
  const health={searchStreak:8,searchCalls:10,labStreak:3,labCalls:4};
  const reflect=failureReflection(health);
  const cue=reflect();
  assert.match(cue,/search_web failed 8 times/);
  assert.match(cue,/read_url instead/);
  assert.match(cue,/lab failed 3 times/);
  assert.equal(reflect(),'');
  health.labCalls++;
  health.labStreak++;
  assert.doesNotMatch(reflect(),/search_web/);
});

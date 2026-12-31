import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openMemory} from '../memory.js';
import {createSelf} from '../self.js';
import {createTools} from '../tools.js';
import {think} from '../cognition.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

function setup(t,phase) {
  const m=openMemory(':memory:',phase);
  t.after(()=>m.close());
  return m;
}
function step(m,content='',name,result='',args={},turn={}) {
  return m.drives.complete({recalled:[],...turn},{content,
    tool_calls:name?[{function:{name,arguments:JSON.stringify(args)}}]:[]},name?[{content:result}]:[]);
}

test('1. repeated evidence loses novelty and self-authored changes cannot provide it',t=>{
  const m=setup(t,1);
  assert.equal(step(m,'','read_file','1\tSome new evidence').novelty,1);
  assert.equal(step(m,'','read_file','5\tSome new evidence').novelty,0);
  assert.equal(step(m,'','remember','new text').novelty,0);
  assert.equal(step(m,'','search_web','Tool error: failed').novelty,0);
  assert.equal(step(m,'','search_web','[]').novelty,0);
  assert.ok(step(m,'','search_web','[]').familiarity>0.7);
  assert.equal(step(m,'','read_url','Header\n').novelty,0);
  assert.equal(step(m,'').boredom,undefined);
});

test('2. stagnation brings neglected memories back without changing attention or explicit recall',t=>{
  const m=setup(t,2);
  m.remember('A familiar record');
  m.remember('A neglected record');
  const before=m.inspect();
  for (let i=0;i<21;i++) step(m,'same thought',undefined,'',{}, {recalled:[m.get(1)]});
  const cues=m.drives.cues(m,[m.get(1)]);
  assert.equal(cues.quiet,true);
  assert.deepEqual(cues.ranked.map(x=>x.id),[2]);
  assert.deepEqual(m.inspect(),before);
  assert.equal(m.recall('familiar')[0].id,1);
  const old=m.drives.metrics();
  const next=step(m,'','read_file','new knowledge');
  assert.equal(next.boredom,0);
  assert.ok(next.noveltySeeking<old.noveltySeeking);
});

test('the first 50 cycles after each start have no boredom, even after saturation',t=>{
  const dir=mkdtempSync(join(tmpdir(),'will-start-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'test.sqlite');
  for (const start of [0,100]) {
    const m=openMemory(file,5);
    try {
      if (start) {
        assert.equal(m.drives.metrics().cycle,start);
        assert.equal(m.drives.metrics().boredom,0);
        assert.equal(m.drives.metrics().activated,false);
      }
      for (let i=1;i<=50;i++) {
        const metrics=step(m,'same thought');
        assert.equal(metrics.cycle,start+i);
        assert.equal(metrics.boredom,0);
        assert.equal(metrics.activated,false);
        assert.equal(metrics.relief,0);
      }
      const next=step(m,'same thought');
      assert.ok(next.boredom>0 && next.boredom<=0.0185);
      for (let i=52;i<=100;i++) step(m,'same thought');
      assert.equal(m.drives.metrics().boredom,1);
      assert.equal(m.drives.metrics().activated,true);
    } finally { m.close(); }
  }
});

test('boredom builds gradually and distinct observations give lasting relief',t=>{
  const m=setup(t,5);
  const idle=()=>step(m,'same thought');
  for (let i=0;i<50;i++) step(m,'',undefined,'',{}, {hasInput:true});
  const first=idle();
  assert.ok(Math.abs(first.boredom-0.0085)<1e-9);
  for(let i=1;i<18;i++) idle();
  assert.equal(m.drives.metrics().activated,false);
  for(let i=18;i<40;i++) idle();
  assert.equal(m.drives.metrics().boredom,1);
  const read=()=>step(m,'','read_file','Ocean tides follow lunar gravity');
  const fresh=read();
  assert.ok(fresh.relief>0.30 && fresh.relief<=0.36);
  assert.equal(fresh.stagnantCycles,0);
  assert.ok(idle().boredom<0.72);
  assert.equal(read().relief,0);
  assert.equal(step(m,'','read_file','Tool error: unavailable').relief,0);
});

test('3. questions arise from autonomous output, recur, and can be revised or dropped',t=>{
  const m=setup(t,3),{wonder,pick}=m.drives.inquiry;
  step(m,'Why is the sky blue?',undefined,'',{}, {hasInput:true});
  assert.deepEqual(wonder({action:'list'}),[]);
  for(let i=0;i<7;i++) step(m,'How do tides change?');
  assert.equal(wonder({action:'list'}).length,1);
  assert.equal(pick('tides',0).id,1);
  wonder({action:'revise',id:1,question:'Why does water rise?'});
  wonder({action:'investigate',id:1});
  step(m);
  assert.equal(pick('',0).question,'Why does water rise?');
  wonder({action:'abandon',id:1});
  assert.equal(step(m).curiosity,0);
});

test('4. answering from a relevant new observation counts once, self-report alone does not',t=>{
  const m=setup(t,4),{wonder}=m.drives.inquiry;
  function investigate(question) {
    const {id}=wonder({action:'ask',question});
    wonder({action:'investigate',id});
    return id;
  }
  const id=investigate('What causes ocean tides?');
  step(m,'','read_file','Ocean tides are influenced by lunar gravity');
  const response=wonder({action:'resolve',id,answer:'Lunar gravity'});
  assert.equal(response.support.source,'read_file');
  assert.equal(step(m).learningProgress,1);
  assert.equal(step(m).learningProgress,0);
  const another=investigate('What moves ocean water?');
  step(m,'','read_file','Ocean tides are influenced by lunar gravity');
  wonder({action:'resolve',id:another,answer:'Lunar gravity'});
  assert.equal(step(m).learningProgress,0);
  const last=investigate('What makes light scatter?');
  step(m,'','remember','Light hits small particles');
  wonder({action:'resolve',id:last,answer:'Small particles'});
  assert.equal(step(m).learningProgress,0);
});

test('5. a failed prediction becomes familiar, repeated failure prompts recovery, success reduces frustration',t=>{
  const m=setup(t,5);
  const attempt=result=>step(m,'','read_file',result);
  attempt('stable content');
  attempt('stable content');
  assert.equal(attempt('different content').surprise,1);
  assert.equal(m.drives.feedbackCue().unexpected.outcome,'changed result');
  const first=attempt('Tool error: unavailable');
  assert.equal(first.surprise,1);
  attempt('Tool error: unavailable');
  const stuck=attempt('Tool error: unavailable');
  assert.ok(stuck.surprise<first.surprise);
  assert.ok(stuck.frustration>first.frustration);
  assert.equal(m.drives.feedbackCue().repeatedDifficulty,true);
  assert.ok(attempt('recovered').frustration<stuck.frustration);
});


test('cycle integration preserves human input, prioritizes goals and keeps scores out of prompts',async t=>{
  const memory=setup(t,5);
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  const {tools}=createTools(memory,()=>{},self);
  const controller=new AbortController();
  const turns=[];
  await think({memory,self,tools,signal:controller.signal,
    takeInput:()=>turns.length===2?{content:'Hello'}:undefined,
    advance(){
      if (turns.length===3) memory.goals.create({objective:'Active',doneWhen:'Checked'});
      if (turns.length===4) controller.abort();
    },
    async infer(messages) {
      const observation=JSON.parse(messages.at(messages.at(-1).role==='user'?-2:-1).content);
      assert.equal(observation.experience.boredom,undefined);
      assert.equal(observation.drives,undefined);
      turns.push(observation);
      const message={role:'assistant',content:''};
      if (turns.length===1) message.content='I wonder: **How do waves travel?**';
      if (turns.length===2) message.tool_calls=[{id:'a',function:{name:'wonder',arguments:'{"action":"investigate","id":1}'}}];
      return {message};
    }});
  assert.equal(memory.drives.metrics().cycle,4);
  assert.equal(memory.drives.inquiry.pick('',0).question,'How do waves travel?');
  assert.equal(turns[2].externalInput,'Brian');
  assert.equal(turns[3].goals.active.objective,'Active');
  assert.ok(turns.every(x=>x.question===undefined));
});

test('legacy migration, phase zero and restart keep memories and drives separate',t=>{
  const dir=mkdtempSync(join(tmpdir(),'will-drive-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'test.sqlite');
  let m=openMemory(file,0);
  assert.equal(m.drives,undefined);
  m.remember('one');
  const before=m.inspect();
  m.close();
  m=openMemory(file,5);
  step(m,'How might this work?');
  const metrics=m.drives.metrics();
  m.close();
  m=openMemory(file,5);
  assert.deepEqual(m.drives.metrics(),metrics);
  assert.deepEqual(m.inspect(),before);
  assert.equal(m.drives.inquiry.wonder({action:'list'})[0].question,'How might this work?');
  assert.equal(m.get(1).content,'one');
  m.close();
});

test('a measured trial change contributes once after a decision, approval alone does not',t=>{
  const m=setup(t,4);
  const close=()=>step(m,'','discard_change','{"discarded":"behavior"}');
  assert.equal(close().learningProgress,0);
  const baseline={cycles:12,failures:6,attentionChanges:1};
  const during={cycles:6,failures:0,attentionChanges:1};
  step(m,'','inspect_runtime',JSON.stringify({self:{trial:{document:'behavior'},baseline,during}}));
  assert.equal(close().learningProgress,0.5);
  assert.equal(close().learningProgress,0);
});

test('question cooldown and expired investigation prevent constant resurfacing',t=>{
  const m=setup(t,3),{wonder,pick}=m.drives.inquiry;
  const q=wonder({action:'ask',question:'What might come next?'});
  wonder({action:'investigate',id:q.id});
  for(let i=0;i<8;i++) step(m,'done');
  assert.equal(pick('',0),undefined);
  for(let i=0;i<8;i++) step(m,'done');
  assert.equal(pick('',0).id,q.id);
});

test('an interrupted call is neither a surprise nor an observation',t=>{
  const m=setup(t,5);
  const metrics=step(m,'','read_file','Interrupted before execution.');
  assert.equal(metrics.surprise,0);
  assert.equal(metrics.frustration,0);
  assert.equal(metrics.novelty,0);
});

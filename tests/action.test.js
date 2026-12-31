import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openMemory} from '../memory.js';
import {createTools,executeTool} from '../tools.js';
import {createSelf} from '../self.js';
import {think} from '../cognition.js';

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'will-action-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const call=(name,args)=>({id:'a',function:{name,arguments:JSON.stringify(args)}});
function runtime(t,dir=setup(t)) {
  const memory=openMemory(join(dir,'test.sqlite'),5);
  const self=createSelf(dir,{identity:'Will',behaviors:'initial'},true,memory.revisions);
  const {tools}=createTools(memory,()=>{},self);
  const complete=(message,results=[])=>memory.drives.complete({recalled:[]},message,results);
  async function act(name,args) {
    const action=call(name,args);
    const result=await executeTool(tools,action);
    return {result:result.content,metrics:complete({tool_calls:[action]},[result])};
  }
  return {memory,self,tools,complete,act};
}
const run={action:'run',project:'growth',program:'x 2 *',expected:7,confidence:0.8,start:1,steps:3};

test('thoughts never relieve boredom, and plan credit cannot be farmed or end action focus',async t=>{
  const {memory,act,complete}=runtime(t);
  t.after(()=>memory.close());
  for (let i=0;i<50;i++) memory.drives.complete({recalled:[],hasInput:true},{},[]);
  let previous=0;
  for (let i=0;i<40;i++) {
    const metrics=complete({content:'My plan is '+i,reasoning_content:'New thought '+i});
    assert.ok(metrics.boredom>=previous);
    assert.equal(metrics.relief,0);
    previous=metrics.boredom;
  }
  const goal={objective:'Growth',doneWhen:'Measured',nextStep:'Test doubling'};
  const plan=(await act('create_goal',goal)).metrics;
  assert.ok(Math.abs(plan.relief-0.08)<1e-9);
  assert.ok(plan.activated);
  assert.equal(plan.stagnantCycles,41);
  for (const nextStep of ['Test doubling','Try tripling'])
    assert.equal((await act('update_goal',{id:1,progress:'planning',nextStep})).metrics.relief,0);
  assert.equal((await act('remember',{content:'I succeeded'})).metrics.relief,0);
  const first=(await act('lab',run)).metrics;
  assert.equal(first.activated,true);
  assert.equal(first.reason,'experiment');
  assert.ok(Math.abs(first.relief-0.40)<1e-9);
  assert.equal(memory.drives.feedbackCue().prediction.matched,false);
  assert.equal((await act('lab',{...run,project:'relabel',expected:8})).metrics.relief,0);
  for (const start of [2,3,4]) await act('lab',{...run,start});
  assert.equal(memory.drives.metrics().activated,false);
});

test('activation replaces stale attention on the next autonomous inference even with a goal',async t=>{
  const {memory,self,tools,complete}=runtime(t);
  t.after(()=>memory.close());
  memory.setState('attention','old focus');
  memory.goals.create({objective:'Investigate',doneWhen:'Verified'});
  for(let i=0;i<80 && !memory.drives.metrics().activated;i++) complete({content:'Reflecting '+i});
  assert.equal(memory.drives.metrics().activated,true);
  const controller=new AbortController();
  let cycle=0;
  await think({memory,self,tools,signal:controller.signal,takeInput:()=>cycle===1?{content:'Hi'}:undefined,
    advance(){if (++cycle===3) controller.abort();},
    async infer(messages,available,signal,preview,options) {
      const input=JSON.parse(messages.at(cycle===1?-2:-1).content);
      if (cycle===1) {
        assert.equal(input.attentionShift,undefined);
        assert.equal(input.state.attention,'old focus');
        assert.equal(options.checkpoint,false);
      } else {
        assert.deepEqual(input.attentionShift,{reason:'Boredom activation',
          focus:'You are becoming bored with the current situation.'});
        assert.doesNotMatch(messages[0].content,/Leave the repeated draft|When attentionShift appears/);
        assert.equal(input.memory.recallQuery,'');
        assert.equal(input.state.attention,input.attentionShift.focus);
        assert.equal(options.checkpoint,false);
        assert.deepEqual(available.map(t=>t.name),tools.map(t=>t.name));
        assert.ok(available.findIndex(t=>t.name==='lab')>0);
        assert.ok(!messages.some(m=>m.content==='more reflection'));
      }
      if (cycle===2) return {message:{role:'assistant',tool_calls:[call('lab',run)]}};
      return {message:{role:'assistant',content:'more reflection'}};
    }});
  assert.equal(memory.inspect().state.attention,'old focus');
  assert.equal(memory.drives.metrics().action,'lab');
  assert.equal(memory.drives.metrics().reason,'experiment');
});

test('sandbox rejects host access and oversized runs, retains artifacts and investigations across restart',async t=>{
  const dir=setup(t);
  const {memory,act}=runtime(t,dir);
  for (const args of [{program:'process.exit()'},{steps:129},{program:'x 0 /'}]) {
    const {metrics,result}=await act('lab',{...run,...args});
    assert.match(result,/^Tool error/);
    assert.equal(metrics.relief,0);
  }
  await act('wonder',{action:'ask',question:'How does growth change?'});
  await act('wonder',{action:'investigate',id:1,nextStep:'Measure doubling'});
  await act('lab',run);
  memory.close();
  const next=runtime(t,dir);
  t.after(()=>next.memory.close());
  const lead=next.memory.drives.inquiry.pick('',1,true);
  assert.equal(lead.nextStep,'Measure doubling');
  assert.equal(lead.evidence[0].run,1);
  const {result,metrics}=await next.act('lab',{action:'read',id:1});
  assert.deepEqual(JSON.parse(result).series,[1,2,4,8]);
  assert.equal(metrics.relief,0);
});

test('self edits need measured improvement, preserve revisions and reject external edits on rollback',t=>{
  const dir=setup(t);
  mkdirSync(join(dir,'behaviors'));
  const file=join(dir,'behaviors/core.md');
  writeFileSync(file,'initial');
  const {memory,self}=runtime(t,dir);
  Object.assign(self.counters(),{samples:5,productive:2});
  self.experiment('behavior','changed','Improve completion');
  assert.throws(()=>self.adopt(),/five/);
  Object.assign(self.counters(),{samples:5,productive:2});
  assert.throws(()=>self.adopt(),/improvement/);
  self.counters().productive=4;
  self.adopt();
  assert.equal(readFileSync(file,'utf8'),'changed');
  memory.close();
  const reopened=openMemory(join(dir,'test.sqlite'),5);
  t.after(()=>reopened.close());
  const after=createSelf(dir,{behaviors:'changed'},true,reopened.revisions);
  Object.assign(after.counters(),{samples:5,productive:1});
  assert.equal(after.inspect().rollback.monitor.regressed,true);
  writeFileSync(file,'external');
  assert.throws(()=>after.rollback(),/changed on disk/);
  writeFileSync(file,'changed');
  after.rollback();
  assert.equal(readFileSync(file,'utf8'),'initial');
});

test('maximum boredom samples two memories only when more than five are stored',async t=>{
  const {memory,self,tools}=runtime(t);
  t.after(()=>memory.close());
  const saved=Array.from({length:6},(_,i)=>'Memory '+i);
  const controller=new AbortController();
  let cycle=0;
  t.mock.method(memory.drives,'metrics',()=>({boredom:cycle===8?0.9999:1,stagnantCycles:30}));
  await think({memory,self,tools,signal:controller.signal,takeInput:()=>cycle===7?{content:'Hello'}:undefined,
    advance(){
      if (cycle<6) memory.remember(saved[cycle]);
      if (++cycle===9) controller.abort();
    },
    async infer(messages){
      const observation=JSON.parse(messages.at(cycle===7?-2:-1).content);
      const shift=observation.attentionShift;
      assert.doesNotMatch(messages[0].content,/Leave the repeated draft|When attentionShift appears/);
      if (cycle===7) assert.equal(shift,undefined);
      else if (cycle===8) {
        assert.equal(shift.focus,'You are becoming bored with the current situation.');
        assert.equal(shift.memories,undefined);
      } else {
        assert.equal(shift.focus,cycle>5?'You’re bored,':'You’re bored.');
        if (cycle<=5) {
          assert.equal(shift.memories,undefined);
          assert.doesNotMatch(messages.at(-1).content,/Memory [0-5]/);
        }
        const texts=shift.memories??[];
        assert.equal(texts.length,cycle>5?2:0);
        assert.equal(new Set(texts).size,texts.length);
        for (const text of texts) {
          assert.ok(saved.slice(0,cycle).includes(text));
          assert.equal(messages.at(-1).content.split(text).length,2);
        }
      }
      return {message:{role:'assistant',content:'Thinking'}};
    }});
});

test('even maximum boredom allows a checkpoint to continue thinking',async t=>{
  const {memory,self,tools,complete}=runtime(t);
  t.after(()=>memory.close());
  for (let i=0;i<100;i++) complete({content:'Repeated'});
  assert.equal(memory.drives.metrics().boredom,1);
  const controller=new AbortController();
  let step=0;
  await think({memory,self,tools,signal:controller.signal,takeInput:()=>undefined,
    advance:()=>controller.abort(),
    async infer(messages,available,signal,preview,options) {
      step++;
      assert.equal(options.checkpoint,step===2);
      if (step===1) {
        assert.doesNotMatch(messages.at(-1).content,/skip further planning/i);
        return {finish_reason:'length',message:{role:'assistant',reasoning_content:'First consider'}};
      }
      if (step===2) {
        assert.ok(available.some(tool=>tool.name==='continue_thinking'));
        return {message:{role:'assistant',tool_calls:[call('continue_thinking',{})]}};
      }
      assert.equal(messages.at(-1).reasoning_content,'First consider');
      return {message:{role:'assistant',content:'Done'}};
    }});
  assert.equal(step,3);
});

test('both exact maxima pause the active goal once and preserve working context',async t=>{
  const {memory,self,tools}=runtime(t);
  t.after(()=>memory.close());
  const {goal}=memory.goals.create({objective:'Test logic',doneWhen:'Verified'});
  const saved=memory.remember('A useful observation');
  memory.setState('attention','Keep this');
  const scores=[
    {boredom:1,frustration:0.9999},
    {boredom:0.9999,frustration:1},
    {boredom:1,frustration:1},
    {boredom:1,frustration:1}
  ];
  let i=0;
  t.mock.method(memory.drives,'complete',()=>scores[i]);
  const context=[];
  const controller=new AbortController();
  await think({memory,self,tools,context,signal:controller.signal,takeInput:()=>undefined,
    advance(){
      assert.equal(memory.goals.summary().active?.id,i<2?goal.id:undefined);
      if (++i===scores.length) controller.abort();
    },
    async infer(messages){
      if (i===3) {
        assert.equal(JSON.parse(messages.at(-1).content).goals.active,null);
        assert.ok(messages.some(m=>m.content==='before pause'));
      }
      return {message:{role:'assistant',content:'before pause'}};
    }});
  const record=memory.goals.review({id:goal.id});
  assert.equal(record.goal.status,'paused');
  assert.equal(record.progress.length,2);
  assert.match(record.progress[0].note,/boredom and frustration/);
  assert.equal(context.length,4);
  assert.equal(memory.inspect().state.attention,'Keep this');
  assert.equal(memory.get(saved.id).content,saved.content);
});

test('a reload with both scores at maximum pauses the goal before inference',async t=>{
  const {memory,self,tools,complete}=runtime(t);
  t.after(()=>memory.close());
  memory.goals.create({objective:'Test logic',doneWhen:'Verified'});
  for (let i=0;i<100;i++)
    complete({tool_calls:[call('lab',{})]},[{content:'Tool error: invalid'}]);
  assert.equal(memory.drives.metrics().frustration,1);
  assert.equal(memory.drives.metrics().boredom,1);
  const controller=new AbortController();
  await think({memory,self,tools,signal:controller.signal,takeInput:()=>undefined,
    advance:()=>controller.abort(),
    async infer(messages){
      assert.equal(JSON.parse(messages.at(-1).content).goals.active,null);
      return {message:{role:'assistant',content:'Fresh direction'}};
    }});
  assert.equal(memory.goals.summary().deferred,1);
});

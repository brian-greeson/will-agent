import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {openMemory,checkSchema} from '../memory.js';
import {createTools,executeTool} from '../tools.js';
import {createSelf} from '../self.js';
import {think} from '../cognition.js';

const plan={objective:'Compare two observations',doneWhen:'Document one difference',motivation:'Curiosity',nextStep:'Review first observation'};

test('older databases open with empty goals, preserving state, memories and the capacity budget',t=>{
  const dir=mkdtempSync(join(tmpdir(),'will-goals-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'will.sqlite');
  let memory=openMemory(path);
  memory.remember('Keep this');
  memory.setState('focus','Existing');
  const state=memory.inspect(),budget=memory.stateCapacity();
  memory.close();
  const db=new DatabaseSync(path);
  db.exec('DROP TABLE will_goal_events; DROP TABLE will_goals');
  checkSchema(db);
  db.close();
  memory=openMemory(path);
  assert.equal(memory.goals.summary().active,null);
  memory.goals.create(plan);
  memory.close();
  memory=openMemory(path);
  t.after(()=>memory.close());
  assert.deepEqual(memory.inspect(),state);
  assert.deepEqual(memory.stateCapacity(),budget);
  assert.equal(memory.get(1).content,'Keep this');
  assert.equal(memory.goals.summary().active.doneWhen,plan.doneWhen);
});

test('goal revisions and status transitions preserve history and reject competing active goals',t=>{
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  const {goals}=memory;
  assert.throws(()=>goals.create({...plan,doneWhen:' '}));
  const {goal:{id}}=goals.create(plan);
  assert.throws(()=>goals.create(plan),/active/);
  assert.throws(()=>goals.update({id,progress:'',status:'completed'}));
  assert.equal(goals.review({id}).progress.length,1);
  memory.experience(0.5);
  goals.update({id,progress:'Need another sample',status:'blocked',doneWhen:'Compare three samples'});
  assert.equal(goals.summary().deferred,1);
  assert.equal(goals.review({status:'blocked'}).goals[0].id,id);
  const other=goals.create(plan).goal.id;
  assert.throws(()=>goals.update({id,status:'active',progress:'Ready'}),/active/);
  goals.update({id:other,status:'abandoned',progress:'No longer relevant'});
  goals.update({id,status:'active',progress:'Have samples',nextStep:''});
  goals.update({id,status:'paused',progress:'Taking a break'});
  goals.update({id,status:'active',progress:'Ready'});
  goals.update({id,status:'completed',progress:'Compared all three'});
  assert.equal(goals.summary().active,null);
  assert.throws(()=>goals.update({id,status:'active',progress:'Resume'}),/closed/);
  const first=goals.review({id});
  assert.equal(first.progress[0].note,'Compared all three');
  const older=goals.review({id,offset:first.nextOffset});
  assert.equal(older.progress[0].position,0.5);
  assert.equal(older.progress[0].changes.doneWhen,'Compare three samples');
  assert.equal(older.progress[1].changes.doneWhen,plan.doneWhen);
});

test('only completed tool calls create and finish goals, with progress visible next cycle',async t=>{
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  const {tools}=createTools(memory,()=>{},self);
  const controller=new AbortController();
  const call=(name,args)=>({id:name,function:{name,arguments:JSON.stringify(args)}});
  const invalid=await executeTool(tools,call('update_goal',{id:1,status:'random',progress:'x'}));
  assert.match(invalid.content,/Invalid status/);
  let cycles=0;
  await think({memory,self,tools,takeInput:()=>undefined,signal:controller.signal,
    advance(){memory.experience();if (++cycles===5) controller.abort();},
    async infer(messages) {
      const {goals}=JSON.parse(messages.at(-1).content);
      assert.match(messages[0].content,/create_goal/);
      assert.equal(goals.active?.id,cycles===2 || cycles===3?1:undefined);
      if (cycles===0) return {message:{role:'assistant',content:'I will create a goal.'}};
      if (cycles===3) assert.equal(goals.latestProgress[0].note,'Observed a difference');
      const action=[null,call('create_goal',plan),call('update_goal',{id:1,progress:'Observed a difference'}),
        call('update_goal',{id:1,status:'completed',progress:'Documented it'}),call('review_goals',{})][cycles];
      return {message:{role:'assistant',tool_calls:[action]}};
    }});
  assert.equal(memory.goals.review({id:1}).goal.status,'completed');
  assert.equal(memory.count(),0);
});

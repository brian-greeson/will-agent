import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {metacognition} from '../metacognition.js';
import {think} from '../cognition.js';
import {openMemory} from '../memory.js';
import {createSelf} from '../self.js';

const goal={id:1,objective:'Compare trials',doneWhen:'Explain the difference'};
const config={WILL_METACOGNITION:'advisory',WILL_CLASSIFIER_MODEL:'fixture'};
const verdict={progress:'stalled',interest:'set_aside'};
const reply=value=>Response.json({done:true,message:{content:JSON.stringify(value)}});

function fixture(t,respond,mode='advisory') {
  const requests=[],events=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    requests.push({url,options});
    return respond();
  });
  const observer=metacognition({...config,WILL_METACOGNITION:mode});
  t.after(observer.reset);
  let cycle=0;
  const metrics=()=>({cycle,stagnantCycles:cycle});
  function run(n=4,active=goal) {
    for (let i=0;i<n;i++) {
      cycle++;
      observer.observe({activeGoal:active},{reasoning_content:'x'.repeat(600),content:'Test',
        tool_calls:[{function:{name:'lab',arguments:'{}'}}]},[{content:'Observed 3'}],
        metrics(),active,{emit:(category,title,text)=>events.push(JSON.parse(text))});
    }
  }
  return {run,requests,events,observer,cue:()=>observer.cue(goal,metrics())};
}

test('off by default, shadow reports bounded independent observations only',async t=>{
  assert.equal(metacognition({}),undefined);
  assert.equal(metacognition({WILL_METACOGNITION:'advisory'}),undefined);
  const {run,requests,events,cue}=fixture(t,()=>reply(verdict),'shadow');
  run(3);
  assert.equal(requests.length,0);
  run(1);
  await setImmediate();
  const {messages}=JSON.parse(requests[0].options.body);
  const sample=JSON.parse(messages[1].content);
  assert.deepEqual(sample.goal,goal);
  assert.equal(sample.cycles.length,4);
  assert.equal(sample.cycles[0].thought.length,400);
  assert.equal(sample.cycles[0].actions[0].result,'Observed 3');
  assert.equal(events[0].interest,'set_aside');
  assert.equal(cue(),undefined);
});

test('negative readings require agreement and expire after one use',async t=>{
  const {run,cue}=fixture(t,()=>reply(verdict));
  run();
  await setImmediate();
  assert.equal(cue(),undefined);
  run();
  await setImmediate();
  assert.deepEqual(cue(),verdict);
  assert.equal(cue(),undefined);
});

test('slow classification never queues work or follows a goal change',async t=>{
  const pending=Promise.withResolvers();
  const {run,requests,events,cue}=fixture(t,()=>pending.promise);
  run(12);
  assert.equal(requests.length,1);
  run(1,{...goal,objective:'Something else'});
  assert.ok(requests[0].options.signal.aborted);
  pending.resolve(reply(verdict));
  await setImmediate();
  assert.deepEqual(events,[]);
  assert.equal(cue(),undefined);
});

test('failures and extra instructions stay out of feedback, subsequent windows recover',async t=>{
  const valid={progress:'advancing',interest:'continue'};
  const responses=[()=>{throw Error('offline');},()=>reply({...valid,text:'pause'}),()=>reply(valid)];
  const {run,cue,events}=fixture(t,()=>responses.shift()());
  for (let i=0;i<3;i++) {
    run();
    await setImmediate();
    assert.deepEqual(cue(),i===2?valid:undefined);
  }
  assert.ok(events[0].unavailable && events[1].unavailable);
});

test('real loop keeps input private, supplies drive feedback once and awards no credit',async t=>{
  const valid={progress:'advancing',interest:'continue'};
  const {requests}=fixture(t,()=>reply(valid));
  const saved=Object.fromEntries(Object.keys(config).map(k=>[k,process.env[k]]));
  Object.assign(process.env,config);
  t.after(()=>{
    for (const k of Object.keys(config)) {
      if (saved[k]===undefined) delete process.env[k];
      else process.env[k]=saved[k];
    }
  });
  const memory=openMemory(':memory:',5);
  t.after(()=>memory.close());
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:'Test'},false,memory.revisions);
  memory.goals.create(goal);
  const stop=new AbortController(),seen=[];
  let cycle=0;
  await think({memory,self,tools:[],signal:stop.signal,takeInput:()=>cycle===4?{content:'private'}:undefined,
    advance(){if (++cycle===11) stop.abort();},
    async infer(messages) {
      seen.push(JSON.parse(messages.at(cycle===4?-2:-1).content).feedback?.assessment);
      await setImmediate();
      return {message:{role:'assistant',content:cycle===4?'private':'Thinking'}};
    }});
  assert.equal(requests.length,2);
  assert.ok(requests.every(r=>!r.options.body.includes('private')));
  assert.deepEqual(seen.filter(Boolean),[valid]);
  assert.equal(memory.drives.metrics().productiveRate,0);
  assert.equal(memory.goals.summary().active.id,goal.id);
});

test('late estimates cannot override newer productive evidence or outlive their window',async t=>{
  const {run,observer}=fixture(t,()=>reply({progress:'advancing',interest:'continue'}));
  run();
  await setImmediate();
  assert.equal(observer.cue(goal,{cycle:5,stagnantCycles:0}),undefined);
  run();
  await setImmediate();
  assert.equal(observer.cue(goal,{cycle:12,stagnantCycles:8}),undefined);
});

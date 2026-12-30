import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openMemory} from '../memory.js';
import {createSelf} from '../self.js';
import {createTools} from '../tools.js';
import {think} from '../cognition.js';

test('automatic recall distinguishes stored memories from current matches',async t=>{
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  const controller=new AbortController();
  memory.remember('Exploration');
  memory.remember('Synthesis');
  memory.associate(1,2);
  let cycle=0;
  await think({memory,self,tools:[],signal:controller.signal,
    takeInput:()=>cycle ? {content:'Exploration'} : undefined,
    advance(){ if (++cycle===2) controller.abort(); },
    async infer(messages) {
      assert.match(messages[0].content,/stay saved without reinforcement/);
      const observation=messages.at(cycle?-2:-1);
      assert.equal(observation.role,'system');
      const {origin,externalInput,memory:summary}=JSON.parse(observation.content);
      assert.equal(origin,'internal');
      assert.equal(externalInput,cycle?'Brian':null);
      assert.deepEqual(messages.filter(m=>m.role==='user'),cycle?[{role:'user',content:'Exploration'}]:[]);
      assert.equal(summary.totalStored,2);
      assert.equal(summary.recallQuery,cycle?'Exploration':'');
      assert.deepEqual(summary.spontaneousRecall.map(m=>m.id),cycle?[1,2]:[]);
      return {message:{role:'assistant',content:'done'}};
    }});
});

test('reload preserves Brian history and keeps media separate from internal observations',async t=>{
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  const controller=new AbortController();
  const reply={role:'assistant',content:'done'};
  const prior={role:'user',content:'Brian: earlier'};
  const context=[[{role:'user',content:'{"position":134}'},reply],[prior,reply]];
  const media=[{type:'image_url',image_url:{url:'data:image/png;base64,AAAA'}},{type:'text',text:'look'}];
  let cycle=0;
  await think({memory,self,context,tools:[],signal:controller.signal,
    takeInput:()=>cycle ? undefined : {role:'user',content:media},
    advance(){ if (++cycle===2) controller.abort(); },
    async infer(messages) {
      assert.equal(messages[1].role,'system');
      assert.deepEqual(messages.filter(m=>m.role==='user'),[prior,{role:'user',content:cycle?'Brian: look':media}]);
      if (cycle) {
        assert.equal(JSON.parse(messages.at(-1).content).externalInput,null);
        assert.doesNotMatch(JSON.stringify(messages),/image_url/);
      }
      return {message:reply};
    }});
});

test('repetition retries with the original message, no draft and a fresh recall cue',async t=>{
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  const controller=new AbortController();
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  let calls=0,inputs=0;
  await think({memory,self,tools:[],signal:controller.signal,
    takeInput(){ inputs++; return {content:'explore'}; },advance:()=>controller.abort(),
    async infer(messages) {
      if (++calls===1) return {finish_reason:'repetition',message:{role:'assistant',reasoning_content:'old draft'}};
      if (calls===2) {
        assert.match(messages.at(-1).content,/going in circles.*act on your choice now.*set this aside/);
        return {message:{role:'assistant',tool_calls:[{function:{name:'continue_thinking'}}]}};
      }
      assert.doesNotMatch(JSON.stringify(messages),/old draft/);
      assert.deepEqual(messages.at(-1),{role:'user',content:'explore'});
      const observation=JSON.parse(messages.at(-2).content);
      assert.equal(observation.memory.recallQuery,'explore');
      assert.equal(observation.attentionShift.reason,'Repeated reasoning');
      return {message:{role:'assistant',content:'done'}};
    }});
  assert.equal(inputs,1);
  assert.equal(calls,3);
});

for (const copies of [0,3]) {
  test('identical reinforcement calls respect repetitionCopies='+copies,async t=>{
    const memory=openMemory(':memory:');
    t.after(()=>memory.close());
    memory.setState('attention','Introspection');
    memory.remember('Introspection');
    memory.setState('repetitionCopies',copies);
    const saved=memory.inspect().state;
    const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
    const {tools}=createTools(memory,()=>{},self);
    const controller=new AbortController();
    let cycle=0;
    await think({memory,self,tools,signal:controller.signal,takeInput:()=>undefined,
      advance(){ if (++cycle===5) controller.abort(); },
      async infer(messages) {
        const observation=JSON.parse(messages.at(-1).content);
        if (cycle===3 && copies) {
          assert.equal(observation.attentionShift.reason,'Repeated tool calls');
          assert.equal(observation.memory.recallQuery,'');
          assert.equal(messages.filter(m=>m.role==='tool').length,3);
          assert.doesNotMatch(JSON.stringify(messages),/prior reasoning/);
        } else {
          assert.equal(observation.attentionShift,undefined);
          assert.equal(observation.memory.recallQuery,'Introspection');
        }
        if (cycle>=3) return {message:{role:'assistant',content:'done'}};
        return {message:{role:'assistant',reasoning_content:'prior reasoning',
          tool_calls:[{id:String(cycle),function:{name:'reinforce',arguments:'{"id":1}'}}]}};
      }});
    assert.deepEqual(memory.inspect().state,saved);
    assert.equal(memory.get(1).recall_count,3);
  });
}

for (const decision of ['continue_thinking','reinforce']) {
  test('second repetition blocks continuation and permits a completed action: '+decision,async t=>{
    const memory=openMemory(':memory:');
    t.after(()=>memory.close());
    memory.remember('Exploration');
    const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
    const {tools}=createTools(memory,()=>{},self);
    const controller=new AbortController();
    const context=[];
    let requests=0;
    await think({memory,self,tools,context,signal:controller.signal,takeInput:()=>undefined,
      advance:()=>controller.abort(),
      async infer(messages,available,signal,preview,{checkpoint}) {
        assert.ok(++requests<=4);
        assert.equal(checkpoint,requests%2===0);
        const call=name=>({id:'1',function:{name,arguments:name==='reinforce'?'{"id":1}':'{}'}});
        if (!checkpoint) return {finish_reason:'repetition',message:{
          role:'assistant',reasoning_content:'looping draft',tool_calls:[call('reinforce')]}};
        assert.ok(messages.every(m=>m.role==='system'));
        assert.match(messages.at(-1).content,/going in circles/);
        assert.equal(available.some(tool=>tool.name==='continue_thinking'),requests===2);
        return {message:{role:'assistant',tool_calls:[call(requests===2?'continue_thinking':decision)]}};
      }});
    assert.equal(requests,4);
    assert.doesNotMatch(JSON.stringify(context),/looping draft|continue_thinking/);
    assert.equal(memory.get(1).recall_count,decision==='reinforce'?1:0);
  });
}

test('Will continues without input, speaks deliberately and chooses experiential weight',async t=>{
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  const sent=[];
  const controller=new AbortController();
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  const {tools,advance}=createTools(memory,message=>{sent.push(message);return 'terminal'},self);
  const call=(name,args)=>({id:name,function:{name,arguments:JSON.stringify(args)}});
  let cycles=0;
  await think({memory,tools,self,signal:controller.signal,
    takeInput:()=>cycles===1 ? {role:'user',content:'hello'} : undefined,
    advance(){ advance(); if (cycles===2) controller.abort(); },
    async infer(messages) {
      if (++cycles===1) return {message:{role:'assistant',content:'temporary',tool_calls:[
        call('experiment',{document:'behavior',content:'Try brevity.',intention:'Compare message length.'})
      ]}};
      assert.match(messages[0].content,/Try brevity/);
      assert.equal(messages[2].content,'temporary');
      assert.match(messages.at(-1).content,/hello/);
      return {message:{role:'assistant',tool_calls:[
        call('configure_memory',{thisTurn:0.25}), call('communicate',{message:'hi'})
      ]}};
    }});
  assert.deepEqual(sent,['hi']);
  assert.equal(memory.inspect().position,1.25);
  assert.deepEqual(memory.recall(),[]);
  assert.equal(self.inspect().baseline.cycles,1);
  assert.equal(self.inspect().during.tools.communicate,1);
  self.discard();
  assert.equal(self.active().behaviors,'');
});

test('a full window continues the same cycle and executes only the finished call',async t=>{
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  const sent=[],thoughts=[];
  const {tools}=createTools(memory,text=>{sent.push(text);return 'terminal'},self);
  const controller=new AbortController();
  const call={id:'1',function:{name:'communicate',arguments:'{"message":"hi"}'}};
  let requests=0,inputs=0;
  await think({memory,self,tools,signal:controller.signal,contextWindow:100,
    takeInput(){ inputs++; return {role:'user',content:'hello'}; },
    onThought:text=>thoughts.push(text),advance:()=>controller.abort(),
    async infer(messages) {
      const last=messages.at(-1);
      if (messages.at(-1).content?.startsWith('Cognitive checkpoint')) {
        assert.equal(last.role,'system');
        assert.deepEqual(messages.filter(m=>m.role==='user'),[{role:'user',content:'hello'}]);
        assert.equal(sent.length,0);
        return {message:{role:'assistant',tool_calls:[{function:{name:'continue_thinking',arguments:'{}'}}]}};
      }
      if (++requests===1) return {finish_reason:'length',usage:{total_tokens:100},
        message:{role:'assistant',reasoning_content:'abcd',tool_calls:[call]}};
      if (requests===2) {
        assert.equal(last.reasoning_content,'cd');
        assert.equal(last.tool_calls,undefined);
        return {finish_reason:'length',message:{role:'assistant',reasoning_content:'cdef',content:'one'}};
      }
      assert.equal(last.content,'one');
      assert.equal(last.reasoning_content,'cdef');
      return {finish_reason:'tool_calls',message:{role:'assistant',content:' two',tool_calls:[call]}};
    }});
  assert.equal(inputs,1);
  assert.deepEqual(thoughts,['one two']);
  assert.deepEqual(sent,['hi']);
  assert.equal(self.inspect().baseline.cycles,1);
});

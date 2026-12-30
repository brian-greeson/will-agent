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
      const summary=JSON.parse(messages.at(-1).content.split('\n')[0]).memory;
      assert.equal(summary.totalStored,2);
      assert.equal(summary.recallQuery,cycle?'Introspection Exploration':'Introspection');
      assert.deepEqual(summary.spontaneousRecall.map(m=>m.id),cycle?[1,2]:[]);
      return {message:{role:'assistant',content:'done'}};
    }});
});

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
        assert.match(messages.at(-1).content,/repeated the same thought/);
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

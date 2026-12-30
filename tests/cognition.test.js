import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openMemory} from '../memory.js';
import {createSelf} from '../self.js';
import {createTools} from '../tools.js';
import {think} from '../cognition.js';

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

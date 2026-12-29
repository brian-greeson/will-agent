import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openMemory} from '../memory.js';
import {createTools} from '../tools.js';
import {think} from '../cognition.js';

test('Will continues without input, speaks deliberately and chooses experiential weight',async t=>{
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  const sent=[];
  const controller=new AbortController();
  const {tools,advance}=createTools(memory,message=>sent.push(message));
  const call=(name,args)=>({id:name,function:{name,arguments:JSON.stringify(args)}});
  let cycles=0;
  await think({memory,tools,identity:'Will',behaviors:'',signal:controller.signal,
    takeInput:()=>cycles===1 ? {role:'user',content:'hello'} : undefined,
    advance(){ advance(); if (cycles===2) controller.abort(); },
    async infer(messages) {
      if (++cycles===1) return {message:{role:'assistant',content:'temporary'}};
      assert.match(messages.at(-1).content,/hello/);
      return {message:{role:'assistant',tool_calls:[
        call('configure_memory',{thisTurn:0.25}), call('communicate',{message:'hi'})
      ]}};
    }});
  assert.deepEqual(sent,['hi']);
  assert.equal(memory.inspect().position,1.25);
  assert.deepEqual(memory.recall(),[]);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {Readable} from 'node:stream';
import {infer,inferenceError,normalizeMessage} from '../inference.js';
import {openMemory} from '../memory.js';
import {createSelf} from '../self.js';
import {createTools} from '../tools.js';
import {think} from '../cognition.js';

const reason="Assistant message must contain either 'content' or 'tool_calls'!";
const invalid=()=>inferenceError(400,{error:{type:'invalid_request_error',message:reason}},2048);
const done={message:{role:'assistant',content:'ok'}};
const send={id:'1',function:{name:'communicate',arguments:'{"message":"once"}'}};

test('a stream ending without content yields valid assistant history on the following request',async t=>{
  const requests=[];
  t.mock.method(http,'request',(_url,_options,reply)=>({
    on(){return this},
    end(body){
      requests.push(JSON.parse(body));
      const data='data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
      reply(Object.assign(Readable.from([data]),{statusCode:200,headers:{'content-type':'text/event-stream'}}));
    }
  }));
  const system={role:'system',content:'observation'};
  const first=await infer([system],[],undefined,()=>{});
  assert.deepEqual(first.message,{role:'assistant',content:''});
  await infer([system,{role:'assistant'},system],[],undefined,()=>{});
  assert.deepEqual(requests[1].messages[1],first.message);
});

test('reasoning-only and empty assistant entries have explicit content on the wire',()=>{
  const m={role:'assistant',reasoning_content:'draft'};
  assert.deepEqual(normalizeMessage(m),{...m,content:''});
  assert.deepEqual(normalizeMessage({...m,content:null,tool_calls:[]}),{...m,content:''});
  assert.equal(m.content,undefined);
  const call={role:'assistant',tool_calls:[send]};
  assert.equal(normalizeMessage(call),call);
});

test('llama.cpp errors keep the diagnostic line and distinct recovery categories',()=>{
  const error=invalid();
  assert.ok(error.message.includes(reason));
  assert.equal(error.code,'invalid_request');
  assert.equal(error.limit,2048);
  assert.equal(inferenceError(400,{error:{type:'exceed_context_size_error'}},100).code,'context_overflow');
  assert.equal(inferenceError(503,'unavailable').transient,true);
  assert.doesNotMatch(inferenceError(400,'bad data:image/png;base64,secret\nprivate prompt').message,/secret|private/);
});

function fixture(t) {
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  const controller=new AbortController();
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  const sent=[];
  const {tools}=createTools(memory,msg=>{sent.push(msg);return 'terminal'},self);
  const logs=[];
  t.mock.method(console,'error',(...args)=>logs.push(args.join(' ')));
  return {memory,controller,sent,logs,options:{memory,self,tools,signal:controller.signal,
    takeInput:()=>undefined,advance(){memory.experience();controller.abort()}}};
}

test('bad history is retired after one clean retry with the same user message',async t=>{
  const {options,logs,sent}=fixture(t);
  const context=[[{role:'system',content:'old'},{role:'assistant',tool_calls:[send]},
    {role:'tool',tool_call_id:'1',content:'previous result'}]];
  let requests=0,inputs=0;
  await think({...options,context,takeInput(){inputs++;return {content:'current input'}},
    async infer(messages) {
      if (++requests===1) throw invalid();
      assert.equal(messages.at(-1).content,'current input');
      assert.equal(messages.length,3);
      return {message:{role:'assistant',tool_calls:[send]}};
    }});
  assert.equal(inputs,1);
  assert.equal(context.length,1);
  assert.deepEqual(sent,['once']);
  assert.ok(logs[0].includes(reason));
});

test('checkpoint recovery drops the partial draft and never executes its calls',async t=>{
  const {options,sent}=fixture(t);
  let requests=0;
  await think({...options,async infer(messages) {
    if (++requests===1) return {finish_reason:'length',message:{role:'assistant',content:'partial draft',tool_calls:[send]}};
    if (requests===2) throw invalid();
    assert.doesNotMatch(JSON.stringify(messages),/partial draft/);
    return done;
  }});
  assert.equal(requests,3);
  assert.deepEqual(sent,[]);
});

test('a rejected cycle releases the next input and continued failure stops after four attempts',async t=>{
  const {options,controller,memory}=fixture(t);
  let requests=0,inputs=0;
  await think({...options,takeInput:()=>({content:String(++inputs)}),
    advance(){if (memory.experience()===2) controller.abort()},
    async infer(messages) {
      if (++requests<=2) throw invalid();
      assert.equal(messages.at(-1).content,'2');
      return done;
    }});
  assert.equal(requests,3);
  assert.equal(inputs,2);
  requests=0;
  await assert.rejects(think({...options,signal:new AbortController().signal,
    async infer(){assert.ok(++requests<=4);throw invalid()}}),/HTTP 400/);
  assert.equal(requests,4);
});

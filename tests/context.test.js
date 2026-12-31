import http from 'node:http';
import {Readable} from 'node:stream';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contextSize, model, infer, repeating, revising, circling} from '../inference.js';

test('rewording the same passage triggers a shift while varied reasoning passes',()=>{
  const passage=Array.from({length:96},(_,i)=>'word'+i);
  const draft=[1,2,3].map(n=>passage.map((w,i)=>i%24===0?w+n:w).join(' ')).join(' ');
  assert.equal(repeating(draft,3),false);
  assert.equal(revising(draft,3),true);
  assert.equal(revising(draft,0),false);
  assert.equal(revising(draft,4),false);
  assert.equal(revising(Array.from({length:400},(_,i)=>'word'+i).join(' '),3),false);
});

test('context defaults to 32K and allows aligned sizes within the model limit',()=>{
  assert.equal(contextSize(),32768);
  assert.equal(model.contextWindow,contextSize(process.env.WILL_CONTEXT_SIZE));
  for (const size of [8192,16384,65536,262144])
    assert.equal(contextSize(String(size)),size);
  for (const invalid of ['','4096','8193','32768tokens','262400','NaN'])
    assert.throws(()=>contextSize(invalid),/WILL_CONTEXT_SIZE/);
});

test('repeated changes of mind about the same sources trigger a checkpoint',()=>{
  const draft="I'll go with the first one. It seems comprehensive. "+
    "Wait, I'll pick https://example.org/blog because it gives an overview. "+
    "Actually, let's just read the first one. Wait, I'll use read_url for https://example.org/blog. "+
    "Actually, I'll just pick the first one.";
  assert.equal(repeating(draft,3),false);
  assert.equal(revising(draft,3),false);
  assert.equal(circling(draft,3),true);
  assert.equal(circling(draft,4),false);
  assert.equal(circling(draft,0),false);
  assert.equal(circling(draft+' New evidence changes the question.'.repeat(10),3),false);
});

test('different targets, ordinary planning and brief reconsideration pass',()=>{
  const plan=Array.from({length:6},(_,i)=>"Actually, I’ll use read_url for https://example.org/"+i+". ").join('');
  assert.equal(circling(plan,3),false);
  assert.equal(circling("I'll read the survey. I'll read the blog. ".repeat(3),3),false);
  assert.equal(circling("Wait, I'll read the survey. Actually, I'll read the blog. Wait, I'll read the survey.",3),false);
});

test('streaming interrupts indecision only in reasoning, before a tool call',async t=>{
  const blog='https://nebius.com/blog/posts/model-pre-training/transformer-alternatives-2024';
  const excerpt="Wait, I'll just pick the first one. Actually, let's just pick the first one. "+
    "I'll use read_url. Actually, I'll read the first one. Wait, I'll use read_url for "+blog+". "+
    "Wait, I'll just read the first one. Actually, I'll just read the first one. "+
    "Wait, I'll use read_url for https://arxiv.org/html/2408.00386v1. "+
    "Actually, I'll pick the one from Nebius because it's a blog and might be easier.";
  let channel,calling;
  t.mock.method(http,'request',(_url,_options,respond)=>({
    on(){return this;},
    end(){
      const events=excerpt.match(/.{1,4}/g).map((part,i)=>{
        const delta={[channel]:part};
        if (calling && !i) delta.tool_calls=[{index:0,function:{name:'read_url',arguments:'{}'}}];
        return 'data: '+JSON.stringify({choices:[{delta}]})+'\n';
      });
      events.push('data: {"choices":[{"finish_reason":"stop"}]}\ndata: [DONE]\n');
      respond(Object.assign(Readable.from(events),{statusCode:200,headers:{'content-type':'text/event-stream'}}));
    }
  }));
  for ([channel,calling] of [['reasoning_content',false],['content',false],['reasoning_content',true]]) {
    const result=await infer([],[],undefined,undefined,{copies:3});
    assert.equal(result.finish_reason,channel==='content'||calling?'stop':'repetition');
  }
});

test('normal and checkpoint requests enable thinking with the configured budget',async t=>{
  const requests=[];
  t.mock.method(http,'request',(_url,_options,respond)=>({
    on(){return this;},
    end(body){
      requests.push(JSON.parse(body));
      const data=JSON.stringify({choices:[{message:{role:'assistant',content:'ok'},finish_reason:'stop'}]});
      respond(Object.assign(Readable.from([data]),{statusCode:200,headers:{}}));
    }
  }));
  for (const checkpoint of [false,true]) await infer([],[],undefined,undefined,{checkpoint});
  assert.equal(requests.length,2);
  for (const request of requests) {
    assert.equal(request.chat_template_kwargs.enable_thinking,true);
    assert.equal(request.max_tokens,model.maxTokens);
  }
});

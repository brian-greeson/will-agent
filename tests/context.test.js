import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contextSize, model, repeating, revising} from '../inference.js';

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

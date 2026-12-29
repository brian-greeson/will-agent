import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contextSize, model} from '../inference.js';

test('context defaults to 32K and allows aligned sizes within the model limit',()=>{
  assert.equal(contextSize(),32768);
  assert.equal(model.contextWindow,contextSize(process.env.WILL_CONTEXT_SIZE));
  for (const size of [8192,16384,65536,262144])
    assert.equal(contextSize(String(size)),size);
  for (const invalid of ['','4096','8193','32768tokens','262400','NaN'])
    assert.throws(()=>contextSize(invalid),/WILL_CONTEXT_SIZE/);
});

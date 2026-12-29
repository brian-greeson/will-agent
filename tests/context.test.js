import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compactionFor, contextSize, model} from '../models.js';

test('context defaults to 32K and allows aligned sizes within the model limit',()=>{
  assert.equal(contextSize(),32768);
  assert.equal(model.contextWindow,contextSize(process.env.WILL_CONTEXT_SIZE));
  for (const size of [8192,16384,65536,262144])
    assert.equal(contextSize(String(size)),size);
  for (const invalid of ['','4096','8193','32768tokens','262400','NaN'])
    assert.throws(()=>contextSize(invalid),/WILL_CONTEXT_SIZE/);
});

test('compaction expands recent history while leaving room for a full answer',()=>{
  const limits=contextWindow=>compactionFor({...model,contextWindow});
  assert.deepEqual(limits(8192),{reserveTokens:2048,keepRecentTokens:2048,backgroundTokens:512});
  assert.deepEqual(limits(32768),{reserveTokens:4096,keepRecentTokens:8192,backgroundTokens:2048});
  for (const size of [8192,16384,32768,65536,262144]) {
    const {reserveTokens,keepRecentTokens,backgroundTokens}=limits(size);
    assert.ok(reserveTokens>=model.maxTokens);
    assert.ok(keepRecentTokens < size-reserveTokens-backgroundTokens);
  }
});

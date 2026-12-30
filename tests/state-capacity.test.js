import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMemory} from '../memory.js';
import {think} from '../cognition.js';
import {createSelf} from '../self.js';

test('state capacity tracks serialized edits and allows gradual recovery without eviction',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'will-state-'));
  const previous=process.env.WILL_OUTPUT_LIMIT_FILE;
  const path=process.env.WILL_OUTPUT_LIMIT_FILE=join(dir,'output-limit');
  const memory=openMemory(':memory:');
  t.after(()=>{
    memory.close();
    if (previous===undefined) delete process.env.WILL_OUTPUT_LIMIT_FILE;
    else process.env.WILL_OUTPUT_LIMIT_FILE=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  memory.setState('attention','Introspection');
  memory.setState('quoted','"🌿"');
  const used=JSON.stringify({...memory.inspect().state,note:''}).length;
  const full=memory.setState('note','x'.repeat(2048-used));
  assert.deepEqual(full.stateCapacity,{maximum:2048,used:2048,remaining:0,overBy:0});
  assert.throws(()=>memory.setState('extra',1),/State unchanged.*remove_state/);
  assert.equal(memory.inspect().state.extra,undefined);
  const limit=n=>writeFileSync(path+'.state',String(n));
  for (const n of [255,8193,300.5,'bad']) {
    limit(n);
    assert.equal(memory.stateCapacity().maximum,2048);
  }
  limit(8192);
  memory.setState('large','a'.repeat(3000));
  memory.remember('Introspection');
  const controller=new AbortController();
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  await think({memory,self,tools:[],signal:controller.signal,takeInput:()=>undefined,
    advance:()=>controller.abort(),async infer(messages) {
      const observation=JSON.parse(messages.at(-1).content);
      assert.deepEqual(observation.stateCapacity,memory.stateCapacity());
      assert.equal(observation.memory.spontaneousRecall.length,1);
      return {message:{role:'assistant',content:'done'}};
    }});
  limit(256);
  assert.equal(memory.inspect().state.large.length,3000);
  assert.throws(()=>memory.setState('extra',1),/State unchanged/);
  assert.deepEqual(memory.removeState('large').stateCapacity,
    {maximum:256,used:2048,remaining:0,overBy:1792});
  assert.ok(memory.setState('note','short').stateCapacity.remaining>0);
  assert.equal(memory.inspect().state.quoted,'"🌿"');
  assert.equal(memory.count(),1);
});

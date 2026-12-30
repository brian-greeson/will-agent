import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createStore} from '../storage.js';

test('manual snapshots restore memory and state, with rollback after interruption',async t=>{
  const base=mkdtempSync(join(tmpdir(),'will-test-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  for (const file of ['personality/identity.md','behaviors/core.md']) {
    mkdirSync(join(base,file.split('/')[0]));
    writeFileSync(join(base,file),'original');
  }
  const db=join(base,'test.sqlite');
  const store=createStore(db,base);
  const memory=store.open();
  memory.remember('First');
  memory.setState('attention','Learning');
  memory.goals.create({objective:'Learn',doneWhen:'One observation'});
  await store.save('baseline',store.readConfig());
  await assert.rejects(store.save('baseline',store.readConfig()),/already exists/);
  assert.throws(()=>store.load('../bad'));
  const target=store.load('baseline');
  assert.throws(()=>store.replace(target),/in use/);
  memory.remember('Later');
  memory.goals.update({id:1,status:'completed',progress:'Observed a change'});
  memory.removeState('attention');
  memory.close();
  writeFileSync(join(base,'personality/identity.md'),'changed');
  await assert.rejects(store.restore(target,()=>{throw Error('cannot reopen')}),/cannot reopen/);
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {createStore} from '${new URL('../storage.js',import.meta.url)}';
    const store=createStore(process.argv[1],process.argv[2]);
    await store.restore(store.load('baseline'),()=>{store.open();process.exit(42)});
  `,db,base],{encoding:'utf8'});
  assert.equal(child.status,42,child.stderr);
  store.recover();
  assert.equal(store.readConfig().identity,'changed');
  const recovered=store.open();
  assert.equal(recovered.recall().length,2);
  assert.equal(recovered.goals.review({id:1}).goal.status,'completed');
  assert.deepEqual(recovered.inspect().state,{});
  recovered.close();
  const restored=await store.restore(target,store.open);
  assert.equal(restored.inspect().state.attention,'Learning');
  assert.equal(restored.goals.summary().active.id,1);
  assert.equal(restored.goals.review({id:1}).progress.length,1);
  assert.deepEqual(restored.recall().map(r=>r.content),['First']);
  restored.close();
  assert.equal(store.readConfig().identity,'original');
  assert.equal(existsSync(db+'.restore'),false);
  assert.deepEqual(store.list().map(s=>s.name),['baseline']);
  store.deleteSnapshot('baseline');
  assert.deepEqual(store.list(),[]);
});

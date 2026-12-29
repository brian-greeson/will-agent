import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, renameSync, rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BACKGROUND_CONTEXT as ctx} from '@earendil-works/chord/context';
import {AgentDoc} from '@earendil-works/pi-durable';
import {createStore} from '../storage.js';
import {connect, submitInput} from '../agent.js';
import {model} from '../models.js';

function fixture(t) {
  const base=mkdtempSync(join(tmpdir(),'will-phase0-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const db=join(base,'test.sqlite');
  const identity=join(base,'personality/identity.md');
  const behaviors=join(base,'behaviors/core.md');
  mkdirSync(join(base,'personality'));
  mkdirSync(join(base,'behaviors'));
  writeFileSync(identity,'Will');
  writeFileSync(behaviors,'Be curious');
  return {base,db,identity,behaviors,store:createStore(db,base)};
}

async function note(root,data) {
  const sub=await root.submit({type:'write',entry:{kind:'app.note',data}},ctx);
  assert.equal((await sub.wait(ctx)).status,'done');
}
async function notes(root) {
  const page=await root.entries({},10,undefined,ctx);
  return page.items.filter(item=>item.kind==='app.note').map(item=>item.data);
}

test('model change and restart preserve the root, configuration and history',async t=>{
  const {store,db,base}=fixture(t);
  const first=await connect(store,{...model,id:'old-model'});
  try { await note(first.root,'remember'); } finally { await first.harness.close(ctx); }
  for(let i=0;i<2;i++){
    const {root,harness,state}=await connect(createStore(db,base));
    try {
      assert.equal(root.id,first.root.id);
      assert.deepEqual(state,first.state);
      assert.deepEqual(await notes(root),['remember']);
      const agent=await harness.snapshot(AgentDoc,root.id,ctx);
      assert.deepEqual(agent.model,{provider:model.provider,modelId:model.id});
    } finally { await harness.close(ctx); }
  }
});

test('failed or interrupted restores roll back, successful restore discards replaced state',async t=>{
  const {store,db,base,identity,behaviors}=fixture(t);
  const first=await connect(store);
  try {
    await note(first.root,'early');
    await store.save('early',first.state);
    await note(first.root,'late');
  } finally { await first.harness.close(ctx); }
  writeFileSync(identity,'New identity');
  writeFileSync(behaviors,'New behavior');
  const before=store.readConfig();
  const target=store.load('early');
  await assert.rejects(store.restore(target,async()=>{throw Error('cannot reopen');}),/cannot reopen/);
  assert.deepEqual(store.readConfig(),before);

  // Exit with the incoming DB open, leaving its WAL and the transaction marker.
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {connect} from '${new URL('../agent.js',import.meta.url)}';
    import {createStore} from '${new URL('../storage.js',import.meta.url)}';
    const store=createStore(process.argv[1],process.argv[2]);
    await store.restore(store.load('early'),async()=>{ await connect(store); process.exit(42); });
  `,db,base],{encoding:'utf8'});
  assert.equal(child.status,42,child.stderr);
  store.recover();
  assert.deepEqual(store.readConfig(),before);
  const recovered=await connect(store);
  try {
    assert.deepEqual(await notes(recovered.root),['late','early']);
  } finally { await recovered.harness.close(ctx); }

  const restored=await store.restore(target,()=>connect(store));
  try {
    assert.deepEqual(restored.state,first.state);
    assert.deepEqual(await notes(restored.root),['early']);
  } finally { await restored.harness.close(ctx); }
  assert.equal(existsSync(db+'.restore'),false);
  assert.deepEqual(store.list().map(s=>s.name),['early']);
  assert.throws(()=>store.deleteSnapshot('../early'));
  store.deleteSnapshot('early');
  assert.deepEqual(store.list(),[]);
});

test('existing v1 snapshots remain readable',async t=>{
  const {db,store}=fixture(t);
  const session=await connect(store);
  try { await store.save('legacy',session.state); } finally { await session.harness.close(ctx); }
  const dir=join(db+'.snapshots','legacy');
  const [info]=store.list();
  renameSync(join(dir,'will.sqlite'),join(dir,'gemma4.sqlite'));
  writeFileSync(join(dir,'manifest.json'),JSON.stringify({...info,version:1}));
  assert.equal(store.load('legacy').identity,'Will');
});

test('shutdown aborts active work even if the signal arrives during submission',async()=>{
  for(const duringSubmit of [true,false]) {
    const controller=new AbortController();
    const {promise,resolve}=Promise.withResolvers();
    const root={
      async submit() {
        if(duringSubmit) controller.abort();
        else setImmediate(()=>controller.abort());
        return {wait:()=>promise};
      },
      async abort(context,options) {
        assert.equal(options.background,true);
        resolve('aborted');
      }
    };
    assert.equal(await submitInput(root,'test',controller.signal),'aborted');
    await assert.rejects(submitInput(root,'test',controller.signal),{name:'AbortError'});
  }
});

test('recovery refuses unrelated journal directories and leaves their data alone',t=>{
  const {store,db}=fixture(t);
  mkdirSync(db+'.restore');
  const path=join(db+'.restore','incoming.sqlite');
  writeFileSync(path,'unrelated');
  assert.throws(()=>store.recover(),/Unrecognized/);
  assert.ok(existsSync(path));
});

test('a failed commit closes the new harness before rollback',async t=>{
  const {store,db}=fixture(t);
  const first=await connect(store);
  try {
    await store.save('early',first.state);
    await note(first.root,'late');
  } finally { await first.close(); }
  const path=join(db+'.restore','original.sqlite');
  let closed=false;
  await assert.rejects(store.restore(store.load('early'),async()=>{
    const candidate=await connect(store);
    // Simulate unlink failure at commit without depending on filesystem privileges.
    renameSync(path,path+'.tmp');
    mkdirSync(path);
    return {async close(){
      await candidate.close();
      closed=true;
      rmdirSync(path);
      renameSync(path+'.tmp',path);
    }};
  }),/unlink/);
  assert.equal(closed,true);
  assert.equal(store.pendingRestore(),false);
  const recovered=await connect(store);
  try { assert.deepEqual(await notes(recovered.root),['late']); } finally { await recovered.close(); }
});

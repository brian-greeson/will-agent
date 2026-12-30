import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readlinkSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runtimeDirectory} from '../server.js';
import {migrate} from '../migrate-runtime.js';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'will-launcher-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const source=join(dir,'source'),root=join(dir,'lib'),version=join(root,'b13793');
  mkdirSync(source);
  writeFileSync(join(source,'llama-server'),'binary',{mode:0o700});
  writeFileSync(join(source,'lib.so.1'),'library');
  symlinkSync('lib.so.1',join(source,'lib.so'));
  return {source,root,version,current:join(root,'current')};
}

test('verification failure and interruption keep the source and do not publish current',async t=>{
  const {source,root,current}=fixture(t);
  await assert.rejects(migrate(source,root,async()=>{throw Error('no GPU')}),/no GPU/);
  await assert.rejects(migrate(source,root,async()=>false),/did not complete/);
  assert.equal(existsSync(current),false);
  assert.equal(runtimeDirectory('',root,source),source);
  assert.throws(()=>runtimeDirectory('relative',root,source),/absolute/);
  assert.throws(()=>runtimeDirectory(join(root,'missing'),root,source),/ENOENT/);
});

test('only a verified identical copy replaces the bundle, retaining relative library links',async t=>{
  const {source,root,current,version}=fixture(t);
  await migrate(source,root,async candidate=>{
    assert.equal(existsSync(source),true);
    assert.equal(existsSync(current),false);
    assert.equal(candidate,version);
    assert.equal(readlinkSync(join(candidate,'lib.so')),'lib.so.1');
    assert.equal(readFileSync(join(candidate,'lib.so'),'utf8'),'library');
    return true;
  });
  assert.equal(existsSync(source),false);
  assert.equal(runtimeDirectory('',root,source),version);
  assert.equal(readlinkSync(current),'b13793');
});

test('a different active build or changed files prevent cleanup',async t=>{
  const {source,root,current}=fixture(t);
  mkdirSync(root);
  symlinkSync('other',current);
  await assert.rejects(migrate(source,root,async()=>true),/Another current/);
  assert.equal(readlinkSync(current),'other');
  rmSync(current);
  await assert.rejects(migrate(source,root,async()=>{
    writeFileSync(join(source,'extra'),'keep');
    return true;
  }),/diff/);
  assert.equal(readFileSync(join(source,'extra'),'utf8'),'keep');
});

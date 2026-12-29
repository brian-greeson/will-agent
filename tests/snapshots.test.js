import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createStore} from '../storage.js';

test('live WAL, restore, rollback and name safety', async t=>{
 const base=mkdtempSync(join(tmpdir(),'will-test-'));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 for (const file of ['personality/identity.md','behaviors/core.md']) {
  mkdirSync(join(base,file.split('/')[0]));
  writeFileSync(join(base,file),'original');
 }
 const path=join(base,'test.sqlite');
 const store=createStore(path,base);
 const current=store.readConfig();
 const db=new DatabaseSync(path);
 t.after(()=>{if(db.isOpen) db.close()});
 db.exec('PRAGMA journal_mode=WAL; CREATE TABLE memories(value); INSERT INTO memories VALUES (1)');
 await store.save('baseline',current);
 db.exec('INSERT INTO memories VALUES (2)');
 writeFileSync(join(base,'personality/identity.md'),'changed');
 await store.save('safety',store.readConfig());
 await assert.rejects(store.save('baseline',current),/already exists/);
 assert.throws(()=>store.load('../bad'));
 assert.throws(()=>store.load('missing'),/Unknown/);
 assert.throws(()=>store.replace(store.load('baseline')),/in use/);
 db.close();
 function values(){
  const conn=new DatabaseSync(path,{readOnly:true});
  try{return conn.prepare('SELECT value FROM memories').all().map(row=>row.value);}
  finally {conn.close();}
 }
 store.replace(store.load('baseline'));
 assert.deepEqual(values(),[1]);
 assert.equal(store.readConfig().identity,'original');
 store.replace(store.load('safety'));
 assert.deepEqual(values(),[1,2]);
 assert.equal(store.readConfig().identity,'changed');
 assert.equal(store.list().length,2);
});

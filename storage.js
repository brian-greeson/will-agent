import {openNodeSqliteStorage} from '@earendil-works/pi-durable/storage/sqlite/node';
import {openMemory} from './memory.js';
import { DatabaseSync, backup } from 'node:sqlite';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const valid = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const defaults = '/models/agents/pi-durable';
const source = fileURLToPath(new URL('./', import.meta.url));
const read = path => readFileSync(path, 'utf8');
function checkName(name) {
  if (typeof name !== 'string' || !valid.test(name)) throw Error('Use 1–64 letters, digits, underscores or hyphens. Start with a letter or digit.');
}
function verify(file) {
  if (!lstatSync(file).isFile()) throw Error('Missing database file.');
  const db = new DatabaseSync(file, {readOnly:true});
  try {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
        !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get())
      throw Error('Invalid or empty SQLite database.');
  } finally { db.close(); }
}

export function createStore(database = process.env.WILL_DB || process.env.GEMMA_DB, project = source) {
  // Never silently start a second identity when upgrading an existing installation.
  const legacy = join(defaults,'databases/gemma4.sqlite');
  const db = resolve(database || (existsSync(legacy) || existsSync(legacy+'.restore')
    ? legacy : join(defaults,'databases/will.sqlite')));
  const parent = database ? db+'.snapshots' : join(defaults,'backups/snapshots');
  const identity = join(project,'personality/identity.md');
  const behaviors = join(project,'behaviors/core.md');
  function openStorage() {
    mkdirSync(dirname(db), {recursive:true});
    return openNodeSqliteStorage(db);
  }
  function readConfig() {
    return {identity:read(identity),behaviors:read(behaviors)};
  }
  function entry(name) {
    checkName(name);
    const dir = join(parent,name);
    if (!existsSync(dir)) throw Error('Unknown snapshot "'+name+'".');
    if (!lstatSync(dir).isDirectory()) throw Error('Invalid snapshot directory.');
    const info = JSON.parse(read(join(dir,'manifest.json')));
    if (![1,2].includes(info.version) || info.name !== name || info.kind !== 'snapshot')
      throw Error('Invalid manifest for '+name);
    return {dir,info};
  }
  function load(name) {
    const {dir,info} = entry(name);
    const file = join(dir,info.version === 1 ? 'gemma4.sqlite' : 'will.sqlite');
    verify(file);
    return {db:file,identity:read(join(dir,'identity.md')),behaviors:read(join(dir,'core.md'))};
  }
  function list() {
    if(!existsSync(parent)) return [];
    return readdirSync(parent,{withFileTypes:true})
      .filter(d=>d.isDirectory() && valid.test(d.name))
      .map(d=>entry(d.name).info).sort((a,b)=>a.created.localeCompare(b.created));
  }
  async function save(name,state) {
    checkName(name);
    const dest=join(parent,name);
    mkdirSync(parent,{recursive:true,mode:0o700});
    if(existsSync(dest)) throw Error('That snapshot already exists. Choose another name.');
    const tmp=mkdtempSync(join(parent,'.pending-'));
    try {
      const file=join(tmp,'will.sqlite');
      const live=new DatabaseSync(db,{readOnly:true});
      try { await backup(live,file); } finally { live.close(); }
      const copy=new DatabaseSync(file);
      try { copy.exec('PRAGMA journal_mode=DELETE'); } finally { copy.close(); }
      verify(file);
      writeFileSync(join(tmp,'identity.md'),state.identity);
      writeFileSync(join(tmp,'core.md'),state.behaviors);
      const info={version:2,kind:'snapshot',name,created:new Date().toISOString()};
      writeFileSync(join(tmp,'manifest.json'),JSON.stringify(info,null,2)+'\n');
      renameSync(tmp,dest);
    } catch(error) {
      rmSync(tmp,{recursive:true,force:true});
      throw error;
    }
  }
  function deleteSnapshot(name) {
    const {dir}=entry(name);
    rmSync(dir,{recursive:true});
  }

  // The original database is the transaction marker. Move it back last on
  // rollback, or unlink it to commit. Either operation survives a process exit.
  const journal=db+'.restore';
  const marker=join(journal,'will-restore-v1');
  const owner=JSON.stringify({db,identity,behaviors});
  const original=join(journal,'original.sqlite');
  const staged=join(journal,'incoming.sqlite');
  const config=join(journal,'original.json');
  const sidecars=['-wal','-shm','-journal'].map(ext=>db+ext);
  function cleanup() {
    rmSync(staged,{force:true});
    rmSync(config,{force:true});
    unlinkSync(marker);
    rmdirSync(journal);
  }
  function writeConfig(state) {
    for (const [path,text] of [[identity,state.identity],[behaviors,state.behaviors]]) {
      if(read(path)!==text) writeFileSync(path,text,{flush:true});
    }
  }
  // Run under the launcher lock before reading configuration or opening SQLite.
  function recover() {
    if(!existsSync(journal)) return;
    if(!lstatSync(journal).isDirectory()) throw Error('Invalid restore journal.');
    if(!readdirSync(journal).length) return;
    if(!existsSync(marker) || !lstatSync(marker).isFile() || read(marker)!==owner)
      throw Error('Unrecognized restore journal at '+journal+'. Refusing to change it.');
    if(existsSync(original)) {
      if(!lstatSync(original).isFile()) throw Error('Invalid original database.');
      const state=JSON.parse(read(config));
      writeConfig(state);
      // These files can only belong to the incoming database.
      for(const path of sidecars) rmSync(path,{force:true});
      renameSync(original,db);
    }
    cleanup();
  }
  function stage(target) {
    if(sidecars.some(existsSync))
      throw Error('Database still in use. Close other sessions before restoring.');
    if(!lstatSync(db).isFile()) throw Error('Expected a regular database file.');
    if(!existsSync(journal)) mkdirSync(journal,{mode:0o700});
    if(!lstatSync(journal).isDirectory() || readdirSync(journal).length)
      throw Error('Restore journal already in use.');
    writeFileSync(marker,owner,{flag:'wx',flush:true});
    try {
      copyFileSync(target.db,staged);
      verify(staged);
      writeFileSync(config,JSON.stringify(readConfig()),{flush:true,mode:0o600});
      renameSync(db,original);
      writeConfig(target);
      renameSync(staged,db);
    } catch(error) {
      recover();
      throw error;
    }
  }
  function commit() {
    unlinkSync(original);
    // Once committed, a failed cleanup cannot roll the transaction back.
    try { cleanup(); } catch(error) { console.warn('Restore journal cleanup failed:',error.message); }
  }
  function replace(target) {
    stage(target);
    commit();
  }
  async function restore(target,reopen) {
    stage(target);
    let session;
    try {
      session=await reopen();
      commit();
      return session;
    } catch(error) {
      if(session) await session.close();
      recover();
      throw error;
    }
  }
  function pendingRestore() { return existsSync(original); }
  return {openStorage,openMemory:()=>openMemory(db),readConfig,save,load,list,deleteSnapshot,replace,restore,recover,pendingRestore};
}

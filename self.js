import {randomUUID} from 'node:crypto';
import {closeSync, fchmodSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

// Counters belong to the documents used for inference, even if a tool changes them.
function counters() {
  return {cycles:0,inputs:0,tokens:0,attentionChanges:0,tools:{},failures:0};
}

// A trial overlays the committed configuration. Only adoption touches disk.
export function createSelf(project,config,enabled=true) {
  let trial=null, baseline=counters(), during=null;
  const key=()=>trial.document==='identity' ? 'identity' : 'behaviors';

  function experiment(document,content,intention) {
    if (!enabled) throw Error('Self-modification is disabled by the host.');
    if (trial) throw Error('Adopt or discard the current experiment first.');
    if (!['identity','behavior'].includes(document)) throw Error('Choose identity or behavior.');
    if (typeof content!=='string' || typeof intention!=='string' || !intention.trim())
      throw Error('Supply the full replacement text and an intention.');
    trial=Object.freeze({document,content,intention});
    during=counters();
    return {document,intention};
  }

  function adopt() {
    if (!trial) throw Error('No active experiment.');
    if (!during.cycles) throw Error('Experience the proposed document on the next cycle before adopting.');
    const {document,content}=trial;
    const target=join(project,document==='identity' ? 'personality/identity.md' : 'behaviors/core.md');
    const dir=dirname(target);
    const file=lstatSync(target);
    if (!lstatSync(dir).isDirectory() || !file.isFile()) throw Error('Expected a regular project document.');
    const temp=join(dir,'.adopt-'+randomUUID());
    const fd=openSync(temp,'wx',0o600);
    try {
      try {
        writeFileSync(fd,content);
        fchmodSync(fd,file.mode & 0o777);
      } finally { closeSync(fd); }
      if (readFileSync(target,'utf8')!==config[key()])
        throw Error('Document changed on disk. Discard the trial and reload before editing.');
      renameSync(temp,target);
    } finally { rmSync(temp,{force:true}); }
    config[key()]=content;
    baseline=during;
    during=null;
    trial=null;
    return {adopted:document};
  }

  function discard() {
    if (!trial) throw Error('No active experiment.');
    const {document}=trial;
    during=null;
    trial=null;
    return {discarded:document};
  }

  return {experiment,adopt,discard,
    setEnabled(value) {
      enabled=value;
      if (!enabled && trial) discard();
    },
    counters:()=>during??baseline,
    inspect:()=>({enabled,baseline,during,trial}),
    active:()=>trial ? {...config,[key()]:trial.content} : config};
}

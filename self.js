import {randomUUID} from 'node:crypto';
import {closeSync, fchmodSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

// Counters belong to the documents used for inference, even if a tool changes them.
function counters() {
  return {cycles:0,productive:0,samples:0,errors:0,inputs:0,tokens:0,attentionChanges:0,tools:{},failures:0};
}

// A trial overlays the committed configuration. Only adoption touches disk.
export function createSelf(project,config,enabled=true,revisions) {
  let trial=null, baseline=counters(), during=null;
  const key=document=>document==='identity' ? 'identity' : 'behaviors';
  function compare(before,after) {
    if (!before || !after || Math.min(before.samples,after.samples)<5) return {ready:false};
    const delta=field=>after[field]/after.samples-before[field]/before.samples;
    const progress=delta('productive'),errors=delta('errors');
    return {ready:true,progress,errors,improved:progress>=0 && errors<=0 && (progress>=0.1 || errors<=-0.1),
      regressed:progress<=-0.1 || errors>=0.1};
  }
  const history=()=>revisions?.list()??[];
  function latest() {
    return history().findLast(r=>config[key(r.document)]===r.after);
  }

  function experiment(document,content,intention) {
    if (!enabled) throw Error('Self-modification is disabled by the host.');
    if (trial) throw Error('Adopt or discard the current experiment first.');
    if (!['identity','behavior'].includes(document)) throw Error('Choose identity or behavior.');
    if (typeof content!=='string' || !content.trim() || content.length>65536 || typeof intention!=='string' || !intention.trim())
      throw Error('Supply the full replacement text and an intention.');
    trial=Object.freeze({document,content,intention});
    during=counters();
    return {document,intention};
  }

  function adopt() {
    if (!trial) throw Error('No active experiment.');
    const result=compare(baseline,during);
    if (!result.improved) throw Error('Require at least five autonomous samples each and measurable improvement without regression.');
    const {document,content,intention}=trial;
    replace(document,content,{intention,result,baseline,during});
    baseline=counters();
    during=null;
    trial=null;
    return {adopted:document,result};
  }

  function rollback() {
    if (trial) throw Error('Discard the active trial first.');
    const previous=latest();
    if (!previous) throw Error('No matching revision.');
    replace(previous.document,previous.before,{rollbackOf:previous.id});
    baseline=counters();
    return {restored:previous.document};
  }

  function replace(document,content,details) {
    if (!enabled || !revisions) throw Error('Editing or revision storage unavailable.');
    const before=config[key(document)];
    if (content===before) throw Error('Document unchanged.');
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
      if (readFileSync(target,'utf8')!==config[key(document)])
        throw Error('Document changed on disk. Discard the trial and reload before editing.');
      revisions.save({id:randomUUID(),document,before,after:content,...details});
      renameSync(temp,target);
    } finally { rmSync(temp,{force:true}); }
    config[key(document)]=content;
  }

  function discard() {
    if (!trial) throw Error('No active experiment.');
    const {document}=trial;
    during=null;
    trial=null;
    return {discarded:document};
  }

  return {experiment,adopt,discard,rollback,
    setEnabled(value) {
      enabled=value;
      if (!enabled && trial) discard();
    },
    counters:()=>during??baseline,
    inspect:()=>{
      const revision=latest();
      return {enabled,baseline,during,trial,comparison:compare(baseline,during),
        rollback:revision && {id:revision.id,document:revision.document,monitor:compare(revision.during,baseline)}};
    },
    active:()=>trial ? {...config,[key(trial.document)]:trial.content} : config};
}

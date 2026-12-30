import {questions} from './curiosity.js';
import {hash} from 'node:crypto';
import {terms} from './tools/experience.js';
import {cosine,openEncoder} from './tools/embeddings.js';

const digest=s=>hash('sha256',s).slice(0,16);
const clamp=x=>Math.max(0,Math.min(1,x));
const sources=new Set(['search_web','read_url','read_file','list_files']);
// Compare a tool with its recent success rate and the same request with
// its prior stable results. Do not treat changing counters as surprises.
function feedback(prior,actions,results,previous) {
  const attempts=[];
  let surprise=0,frustration=previous*0.84,unexpected;
  for (const [i,call] of actions.entries()) {
    const result=results[i]?.content;
    if (!result || result.startsWith('Interrupted')) continue;
    const {name,arguments:args}=call.function;
    const failed=result.startsWith('Tool error:');
    const attempt={name,failed,request:digest(args),result:digest(result)};
    const history=prior.flatMap(r=>r.attempts??[]).filter(a=>a.name===name);
    const last=history.at(-1);
    const matches=history.filter(a=>a.request===attempt.request);
    const stable=matches.length>=2 && matches.at(-1).result===matches.at(-2).result;
    let deviation=0;
    if (history.length>=2) {
      const expected=history.filter(a=>a.failed).length/history.length;
      deviation=Math.abs(Number(failed)-expected);
    }
    if (sources.has(name) && stable && matches.at(-1).result!==attempt.result)
      deviation=1;
    if (deviation>surprise) {
      surprise=deviation;
      unexpected={tool:name,outcome:failed?'failed':last?.failed?'succeeded':'changed result'};
    }
    if (failed) frustration+=last?.failed?0.32:0.12;
    else if (last?.failed) frustration*=0.25;
    else if (sources.has(name) && stable && matches.at(-1).result===attempt.result)
      frustration+=0.18;
    attempts.push(attempt);
  }
  return {attempts,surprise,unexpected,frustration:clamp(frustration)};
}

function observations(turn,calls,results) {
  const found=[];
  if (turn.hasInput && turn.incomingText?.trim()) found.push(['input',turn.incomingText]);
  for (const [i,name] of calls.entries()) {
    let text=results[i]?.content?.trim();
    if (!sources.has(name) || !text || /^(Tool error:|Interrupted|\[\]|\(empty\))/.test(text)) continue;
    if (name==='read_url') text=text.split('\n').slice(1).join(' ').trim();
    if (name==='read_file') text=text.replace(/^\d+\t/gm,'');
    if (text) found.push([name,text]);
  }
  return found;
}

export function openDrives(db,phase=Number(process.env.WILL_DRIVE_PHASE??5)) {
  if (!Number.isInteger(phase) || phase<0 || phase>5) throw Error('Expected WILL_DRIVE_PHASE 0–5');
  if (!phase) return;
  if (!db.prepare('PRAGMA table_info(will_internal)').all().some(c=>c.name==='drives'))
    db.exec("ALTER TABLE will_internal ADD COLUMN drives TEXT");
  const data=JSON.parse(db.prepare('SELECT drives FROM will_internal').get().drives??'null')
    ?? {cycle:0,seen:[],recent:[],metrics:{}};
  const save=db.prepare('UPDATE will_internal SET drives=? WHERE id=1');
  function persist() { save.run(JSON.stringify(data)); }
  const inquiry=phase>=3?questions(data,persist,phase,sketch):undefined;
  // Trials disappear on restart. Keep the pending comparison equally short-lived.
  let comparison,encoder;
  function checkedExperiment(calls,results) {
    for (const [i,name] of calls.entries()) {
      if (!['experiment','inspect_runtime','adopt_change','discard_change'].includes(name)) continue;
      let result;
      try { result=JSON.parse(results[i]?.content); } catch { continue; }
      if (name==='experiment') comparison=undefined;
      if (name==='inspect_runtime') {
        const {trial,baseline,during}=result?.self??{};
        if (trial && baseline?.cycles>=3 && during?.cycles>=3) {
          const difference=(key)=>during[key]/during.cycles-baseline[key]/baseline.cycles;
          comparison={document:trial.document,failures:difference('failures'),
            shifts:difference('attentionChanges')};
        }
      }
      if (name==='adopt_change' || name==='discard_change') {
        const checked=comparison && (result?.adopted??result?.discarded)===comparison.document;
        const change=checked && Math.max(Math.abs(comparison.failures),Math.abs(comparison.shifts));
        comparison=undefined;
        if (change>=0.1) return true;
      }
    }
    return false;
  }
  try { encoder=openEncoder(); } catch { /* Other models can use lexical similarity. */ }
  function encode(words) {
    try { return encoder?.encode(words); }
    catch {
      encoder.close();
      encoder=undefined;
    }
  }
  function sketch(text) {
    const words=[...terms(text)];
    return {key:digest(text.trim().toLowerCase().replace(/\s+/g,' ')),
      words:words.map(digest),vector:encode(words)};
  }
  function similarity(a,b) {
    if (a.key===b.key) return 1;
    const overlap=a.words.filter(w=>b.words.includes(w)).length;
    const lexical=overlap/Math.sqrt(a.words.length*b.words.length||1);
    return Math.max(lexical,clamp((cosine(a.vector,b.vector)-0.22)/0.78));
  }

  // Suggestions are ephemeral. Never rewrite attention, memories or the active goal.
  function cues(memory,ranked) {
    const {boredom=0,noveltySeeking=0}=data.metrics;
    if (phase<2 || memory.goals?.summary().active) return {ranked};
    const pressure=Math.max(boredom,noveltySeeking*0.8,data.metrics.frustration??0);
    const recent=new Set(data.recent.slice(-6).flatMap(r=>r.ids));
    const rest=pressure>=0.5;
    const choices=rest?ranked.filter(m=>!recent.has(m.id)):ranked;
    const alternate=rest && data.cycle%3===0;
    if (alternate) {
      const pool=memory.spontaneous('',20).filter(m=>!recent.has(m.id));
      if (pool.length) {
        const item=pool[Math.floor(data.cycle/3)%pool.length];
        return {ranked:[item,...choices.filter(m=>m.id!==item.id)],quiet:true};
      }
    }
    return {ranked:choices,quiet:alternate};
  }

  function complete(turn,message,results) {
    const cycle=++data.cycle;
    const actions=message.tool_calls??[];
    const calls=actions.map(c=>c.function.name);
    const thought=sketch([message.content || message.reasoning_content,...actions.map(c=>c.function.arguments)].join(' '));
    const prior=data.recent.slice(-8);
    const repetition=Math.max(0,...prior.map(r=>similarity(thought,r.thought)));
    const action=calls.join(',');
    const outcome=digest(results.map(r=>r.content).join('\n'));
    const repeatedAction=action && prior.some(r=>r.action===action)?1:0;
    const repeatedOutcome=action && prior.some(r=>r.outcome===outcome)?1:0;
    const ids=turn.recalled.map(m=>m.id);
    const recurring=ids.filter(id=>prior.some(r=>r.ids.includes(id))).length/(ids.length||1);
    const familiarity=clamp(0.35*repetition+0.25*repeatedAction+0.25*repeatedOutcome+0.15*recurring);
    let novelty=0;
    for (const [source,text] of observations(turn,calls,results)) {
      const item=sketch(text);
      const known=Math.max(0,...data.seen.map(s=>similarity(item,s)));
      novelty=Math.max(novelty,1-known);
      if (phase>=4 && known<0.95)
        inquiry.observe({key:item.key,words:item.words,source,cycle});
      data.seen=data.seen.filter(s=>s.key!==item.key);
      data.seen.push({...item,cycle,source});
      if (data.seen.length>96) data.seen.shift();
    }
    const signals=phase>=5?feedback(prior,actions,results,data.metrics.frustration??0):{};
    data.recent.push({thought,action,outcome,ids,attempts:signals.attempts});
    if (data.recent.length>16) data.recent.shift();
    data.metrics={phase,cycle,semantic:!!encoder,familiarity,novelty};
    let progress=0;
    if (phase>=4) {
      const compared=checkedExperiment(calls,results);
      progress=data.pendingLearning?1:compared?0.5:0;
      delete data.pendingLearning;
      data.metrics.learningProgress=progress;
      // A run of unrelated observations gradually loses its power to
      // relieve boredom. It still satisfies the drive for novelty.
      data.unintegrated=progress?0:Math.min(12,(data.unintegrated??0)+novelty);
    }
    if (phase>=2) {
      const old=data.previous??{};
      const relief=phase>=4?0.32/(1+0.65*data.unintegrated):0.32;
      const boredom=clamp((old.boredom??0)+0.02+0.11*familiarity-relief*novelty-0.4*progress);
      const noveltySeeking=clamp((old.noveltySeeking??0)+0.035-0.4*novelty);
      Object.assign(data.metrics,{boredom,noveltySeeking});
      data.previous={boredom,noveltySeeking};
    }
    if (phase>=5) {
      const {surprise,frustration,unexpected}=signals;
      data.metrics.surprise=surprise;
      data.metrics.frustration=clamp(frustration-0.4*progress-0.15*novelty);
      data.unexpected=surprise>=0.75?unexpected:undefined;
    }
    if (inquiry) Object.assign(data.metrics,inquiry.finish(turn,message));
    persist();
    return {...data.metrics};
  }
  function feedbackCue() {
    if (phase<5) return;
    const retry=data.metrics.frustration>=0.6;
    if (retry || data.unexpected) return {unexpected:data.unexpected,repeatedDifficulty:retry};
  }
  return {phase,inquiry,cues,complete,feedbackCue,close:()=>encoder?.close(),metrics:()=>({...data.metrics})};
}

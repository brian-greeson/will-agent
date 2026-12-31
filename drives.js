import {metacognition} from './metacognition.js';
import {laboratory} from './tools/lab.js';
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

function parsed(text) {
  try { return JSON.parse(text); } catch { return null; }
}

// A successful goal write must actually supply a next step. Rewording or
// replacing plans cannot earn more credit until new evidence arrives.
function savedPlan(actions,results) {
  for (const [i,{function:call}] of actions.entries()) {
    if (!['create_goal','update_goal','wonder'].includes(call.name)) continue;
    const args=parsed(call.arguments);
    const step=args?.nextStep;
    if (typeof step!=='string' || !/[\p{L}\p{N}]/u.test(step)) continue;
    const result=parsed(results[i]?.content);
    const saved=call.name==='wonder'
      ? args.action==='investigate' && result?.status==='open' && result.nextStep===step.trim()
      : result?.goal?.status==='active' && result.goal.nextStep===step.trim();
    if (saved) return digest(step.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim());
  }
}

function observations(turn,calls,results,actions) {
  const found=[];
  if (turn.hasInput && turn.incomingText?.trim()) found.push(['input',turn.incomingText]);
  for (const [i,name] of calls.entries()) {
    let text=results[i]?.content?.trim();
    if (name==='lab' && parsed(actions[i].function.arguments)?.action==='run') {
      const run=parsed(text);
      // Ignore labels, predictions and run IDs when comparing outcomes.
      if (run?.series) found.push([name,JSON.stringify(run.series),run]);
      continue;
    }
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
  // Keep the run counter intact. Each newly opened session gets its own grace period.
  const boredomAfter=data.cycle+50;
  let boredomStreak=0;
  if (phase>=2 && (data.metrics.boredom || data.metrics.activated || data.previous?.boredom || data.previous?.activated)) {
    Object.assign(data.metrics,{boredom:0,activated:false,relief:0});
    data.previous={...data.previous,boredom:0,activated:false};
    persist();
  }
  const classifier=phase>=5?metacognition():undefined;
  const health=data.toolHealth??={};
  const bindLab=factory=>factory(data,persist);
  const lab=phase>=5?bindLab(laboratory):undefined;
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
        if (trial && result.self.comparison) {
          const {ready,progress,errors}=result.self.comparison;
          comparison=ready?{document:trial.document,failures:errors,shifts:progress}:undefined;
        } else if (trial && baseline?.cycles>=3 && during?.cycles>=3) {
          const difference=(key)=>during[key]/during.cycles-baseline[key]/baseline.cycles;
          comparison={document:trial.document,failures:difference('failures'),
            shifts:difference('attentionChanges')};
        }
      }
      if (name==='adopt_change' || name==='discard_change') {
        if (result?.result?.improved) {
          comparison=undefined;
          return true;
        }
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
    let novelty=0,observed=0,discovery=false,attempted=false;
    let creditedTool;
    const evidence=observations(turn,calls,results,actions);
    for (const [source,text,run] of evidence) {
      const item=sketch(text);
      const known=run?Number(data.seen.some(s=>s.key===item.key)):
        Math.max(0,...data.seen.map(s=>similarity(item,s)));
      novelty=Math.max(novelty,1-known);
      if (source!=='input') {
        attempted=true;
        if (known<0.95) {
          if (!discovery && (run || observed<1-known)) creditedTool=source;
          observed=Math.max(observed,1-known);
          if (run) {
            discovery=true;
            data.prediction={cycle,matched:run.matched,expected:run.expected,actual:run.actual,
              confidence:run.confidence,project:run.project};
          }
        }
      }
      if (phase>=4 && known<0.95)
        inquiry.observe({key:item.key,words:item.words,source,cycle,...(run && {run:run.id})});
      data.seen=data.seen.filter(s=>s.key!==item.key);
      data.seen.push({...item,cycle,source});
      if (data.seen.length>96) data.seen.shift();
    }
    const signals=phase>=5?feedback(prior,actions,results,data.metrics.frustration??0):{};
    data.recent.push({thought,action,outcome,ids,attempts:signals.attempts});
    if (data.recent.length>16) data.recent.shift();
    if (actions.some((a,i)=>calls[i]==='lab' && parsed(a.function.arguments)?.action==='run' &&
        parsed(results[i]?.content)?.series)) health.lastExperiment=cycle;
    data.metrics={phase,cycle,semantic:!!encoder,familiarity,novelty,...health};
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
      const previous=old.boredom??0;
      const fresh=observed>0;
      const plan=savedPlan(actions,results);
      const credit=plan && !data.planned && !data.plans?.includes(plan);
      if (credit && !fresh) {
        data.plans=[...(data.plans??[]),plan].slice(-64);
        data.planned=true;
      }
      if (fresh) data.planned=false;
      // An input or pending credit from another cycle cannot make a
      // thought-only turn rewarding. Only completed actions qualify.
      const supported=progress===1 && calls.includes('wonder');
      const compared=progress===0.5 && (calls.includes('adopt_change') || calls.includes('discard_change'));
      const productive=fresh || supported || compared;
      const idle=!turn.hasInput && !productive;
      data.stale=productive?0:(data.stale??0)+Number(idle);
      data.thoughts=turn.hasInput?data.thoughts??0:calls.length?0:(data.thoughts??0)+1;
      data.autonomous=(data.autonomous??0)+Number(!turn.hasInput);
      data.productive=(data.productive??0)+Number(!turn.hasInput && productive);
      data.sinceObservation=fresh?0:(data.sinceObservation??0)+Number(!turn.hasInput);
      if (discovery || supported) data.lastDiscovery=cycle;
      // Fresh evidence always helps. Only the novelty bonus fades when
      // observations accumulate without being used to answer a question.
      const reward=supported?0.55:compared?0.30:discovery?0.40:
        fresh?0.12+0.24*observed/(1+0.08*(data.unintegrated??0)):credit?0.08:0;
      // Stagnation remains observable during startup without banking pressure.
      if (productive) boredomStreak=0;
      else if (idle && cycle>boredomAfter) boredomStreak++;
      const pressure=cycle>boredomAfter && idle && !credit
        ? 0.00625+0.01*familiarity+0.00225*Math.min(10,boredomStreak)
        : 0;
      const boredom=clamp(previous+pressure-reward);
      // A plan can take the edge off but cannot release the activation latch.
      const activated=boredom>=0.7 || ((old.activated || previous>=0.7) && !(productive && boredom<0.4));
      const reason=supported?'answer':compared?'comparison':discovery?'experiment':fresh?'observation':
        credit?'plan':turn.hasInput?'input':attempted?'repeated':calls.length?'noProgress':'thinking';
      const actionTaken=creditedTool??calls.find(name=>sources.has(name) ||
        ['create_goal','update_goal','lab','wonder','adopt_change','discard_change'].includes(name));
      Object.assign(data.metrics,{activated,reason,...(actionTaken && {action:actionTaken}),relief:Math.max(0,previous-boredom),
        thoughtCycles:data.thoughts,stagnantCycles:data.stale,sinceObservation:data.sinceObservation,
        productiveRate:data.productive/Math.max(1,data.autonomous),productive,
        ...(data.lastDiscovery && {sinceDiscovery:cycle-data.lastDiscovery}),
        ...(data.focus && {investigation:data.focus})});
      const noveltySeeking=clamp((old.noveltySeeking??0)+0.035-0.4*novelty);
      Object.assign(data.metrics,{boredom,noveltySeeking});
      data.previous={boredom,noveltySeeking,activated};
    }
    if (phase>=5) {
      const {surprise,frustration,unexpected}=signals;
      data.metrics.surprise=discovery && !data.prediction.matched
        ? Math.max(surprise,data.prediction.confidence):surprise;
      data.metrics.frustration=clamp(frustration-0.4*progress-0.15*novelty);
      data.unexpected=surprise>=0.75?unexpected:undefined;
    }
    if (inquiry) Object.assign(data.metrics,inquiry.finish(turn,message));
    if (!data.focus) delete data.metrics.investigation;
    persist();
    return {...data.metrics};
  }
  function feedbackCue(goal) {
    if (phase<5) return;
    const retry=data.metrics.frustration>=0.6;
    const prediction=data.prediction?.cycle===data.cycle?data.prediction:undefined;
    const assessment=classifier?.cue(goal,data.metrics);
    if (retry || data.unexpected || prediction || assessment)
      return {unexpected:data.unexpected,repeatedDifficulty:retry,prediction,...(assessment && {assessment})};
  }
  return {phase,health,lab,bindLab,inquiry,cues,complete,feedbackCue,classifier,close:()=>{classifier?.reset();encoder?.close();},metrics:()=>({...data.metrics})};
}

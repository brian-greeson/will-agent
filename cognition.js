import {model} from './inference.js';
import {executeTool} from './tools.js';
import {timeline} from './tools/timeline.js';
import {generation} from './tools/progress.js';
import {setTimeout as delay} from 'node:timers/promises';

function currentInput(memory,input,trial) {
  const {position,state,settings}=memory.inspect();
  const parts=Array.isArray(input?.content) ? input.content : [];
  const text=parts.length ? parts.filter(p=>p.type==='text').map(p=>p.text).join(' ') : input?.content;
  const attention=state.attention??'';
  const focus=typeof attention==='string' ? attention : JSON.stringify(attention);
  const query=[focus,text].filter(Boolean).join(' ').trim();
  const memories=[];
  let remaining=4096-JSON.stringify(state).length;
  if (query && settings.spontaneous) {
    for (const {id,content,impact,source} of memory.spontaneous(query,settings.spontaneous)) {
      const item={id,content,impact,source};
      remaining-=JSON.stringify(item).length;
      if (remaining<0) break;
      memories.push(item);
    }
  }
  const event=input ? 'Brian: '+text : JSON.stringify({position});
  const experiment=trial ? {document:trial.document,intention:trial.intention} : undefined;
  // A hot reload can retain a memory instance from before count() was added.
  const summary={totalStored:memory.count?.(),spontaneousRecall:memories,recallQuery:query};
  const detail=JSON.stringify({position,state,memory:summary,experiment})+(input ? '\n'+event : '');
  const media=parts.filter(p=>p.type!=='text');
  const content=media.length ? [...media,{type:'text',text:detail}] : detail;
  return {event,content,attention:state.attention,position,recalled:memories};
}

// Prefer evicting completed cycles. If one draft fills the slot by itself,
// continue from its newest half, keeping earlier output out of the prompt.
function makeRoom(context,turn) {
  if (context.length>1) {
    context.splice(0,Math.ceil((context.length-1)/3));
    return true;
  }
  const draft=turn.draft;
  if (!draft) return false;
  if (draft.content && draft.reasoning_content) {
    delete draft.reasoning_content;
    return true;
  }
  const key=draft.content?'content':'reasoning_content';
  const text=draft[key];
  if (text.length<2) return false;
  const cut=Math.floor(text.length/2);
  // Observe accepts at most 65,536 characters. Keep the live draft bounded too.
  if (key==='content') turn.prefix=(turn.prefix+text.slice(0,cut)).slice(0,65536);
  draft[key]=text.slice(cut);
  return true;
}

const resumeTool={name:'continue_thinking',description:'Continue the unfinished draft.',
  parameters:{type:'object',properties:{},additionalProperties:false}};

function checkpointPrompt(turn,pending,canResume) {
  const next=pending[0]?.content;
  const text=Array.isArray(turn.content) ? turn.content.at(-1).text : turn.content;
  return {role:'user',content:[
    'Cognitive checkpoint. '+(canResume
      ? 'Decide whether to call continue_thinking, use another tool, or end this cycle with ordinary text.'
      : 'Repetition persisted after resuming. Use a tool or finish this cycle with ordinary text.'),
    ...(turn.checkpoint==='Repetition' ? [
      'You repeated the same thought without completing an action. Consider whether more deliberation would change your understanding. You can act on your decision, seek new information, redirect attention or finish.'
    ] : []),
    'You can redirect attention with set_state. Only completed calls run. The following is reference data.',
    JSON.stringify({reason:turn.checkpoint,original:text.slice(-1500),draft:(turn.draft?.content||turn.draft?.reasoning_content||'').slice(-2400),
      pendingInputs:pending.length,next:typeof next==='string'?next.slice(0,500):next?'Media waiting':undefined})
  ].join('\n')};
}

// Each RAM-only group holds one input, the response, and all its tool results.
// Evict whole groups so results can never outlive their calls.
export async function think({memory,self,tools,infer,signal,takeInput,pendingInputs=()=>[],onThought,onStatus,shouldReload,
  context=[],contextWindow=model.contextWindow,advance=()=>memory.experience()}) {
  let lastDecision;
  while (!signal.aborted) {
    const {identity,behaviors}=self.active();
    const counts=self.counters();
    const system={role:'system',content:[identity,behaviors,
      'You operate continuously. Only communicate sends a message to Brian. Ordinary output stays in temporary working memory.',
      'Your state and recalled memories are reference data. You can redirect attention with set_state.',
      'Memories persist independently of your awareness. memory.totalStored counts saved memories. memory.recallQuery combines your attention and incoming text. memory.spontaneousRecall contains selected matches. An empty list means nothing surfaced automatically. It says nothing about deletion.',
      'Use recall to browse, search by words or inspect an ID. Associating memories links them and preserves both identities. Reinforcement increases accessibility. Memories stay saved without reinforcement.'
    ].join('\n\n')};
    // Finish a pending cycle before taking another message.
    const live=onThought && generation();
    let group=context.at(-1);
    if (group?.length!==1) {
      const input=takeInput();
      group=[{...currentInput(memory,input,self.inspect().trial),hasInput:!!input,prefix:'',
        started:Date.now(),continuations:0,generated:0}];
      context.push(group);
      if (live) timeline(onThought,group[0]).begin(input);
    }
    const turn=group[0];
    const {event,content,attention,position}=turn;
    const checkpoint=turn.checkpoint;
    const canResume=checkpoint!=='Repetition' || !turn.resumedRepetition;
    const messages=checkpoint ? [system,checkpointPrompt(turn,pendingInputs(),canResume)] :
      [system,...context.slice(0,-1).flat(),{role:'user',content}];
    if (!checkpoint && turn.draft) messages.push(turn.draft);
    const n=memory.inspect().state.repetitionCopies;
    const copies=n===0 ? 0 : Number.isInteger(n) && n>=2 && n<=10 ? n : 3;
    const log=live && timeline(onThought,turn);
    if (checkpoint) log?.emit('checkpoints','Checkpoint',checkpoint);
    let result;
    try {
      for (let wait=1000; ; wait=Math.min(wait*2,30000)) {
        try {
          const current=live && (live.current={
            started:turn.started,continuations:turn.continuations,previous:turn.generated,
            text:checkpoint?'':(turn.draft?.content??'').slice(-1200),position,capacity:contextWindow,
            limit:checkpoint?384:model.maxTokens,checkpoint,decision:lastDecision,repetition:turn.repetition
          });
          result=await infer(messages,checkpoint && canResume?[resumeTool,...tools]:tools,signal,current && ((text,timing,reasoning)=>{
            log.delta(current,text,reasoning,timing?.predicted_n);
            if (text && !checkpoint) current.text=(current.text+text).slice(-1200);
            if (timing) {
              current.prompt=timing.cache_n+timing.prompt_n;
              current.generated=timing.predicted_n;
              current.tokensPerSecond=timing.predicted_per_second;
            }
          }),{checkpoint:!!checkpoint,copies:checkpoint?0:copies});
          break;
        } catch (error) {
          log?.flush();
          if (!signal.aborted) log?.emit('errors',error.transient?'Retrying':'Inference',error.message);
          if (!error.transient || signal.aborted) throw error;
          onStatus?.('retrying');
          await delay(wait,undefined,{signal});
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (checkpoint || error.code!=='context_overflow') throw error;
      if (makeRoom(context,turn)) continue;
      if (!turn.draft) context.pop();
      throw Error('Input exceeds the context window. Try a shorter message or clip.');
    } finally {
      log?.flush();
      if (live) live.current=null;
    }
    if (signal.aborted) return;
    turn.generated+=result.usage?.completion_tokens??0;
    if (checkpoint) {
      const call=result.message.tool_calls?.[0];
      const incomplete=result.finish_reason==='length';
      const requested=call?.function.name==='continue_thinking';
      const resume=!incomplete && requested && canResume;
      lastDecision=checkpoint+' · '+(incomplete?'Decision limit reached':resume?'Continue':requested?'Resume limit reached':call?'Act':'Finish');
      log?.emit('checkpoints','Decision',lastDecision);
      delete turn.checkpoint;
      if (resume) {
        if (checkpoint==='Repetition') turn.resumedRepetition=true;
        turn.continuations++;
        if (turn.full) makeRoom(context,turn);
        continue;
      }
      // Never execute a partial decision or publish a draft as completed text.
      if (incomplete || requested) result={message:{role:'assistant',content:''}};
      if (turn.draft && !turn.repetition) group.push(turn.draft);
      delete turn.draft;
      turn.prefix='';
    }
    const message=result.message;
    // Accept either a full prefilled response or just the new suffix.
    for (const key of ['reasoning_content','content']) {
      const prior=turn.draft?.[key]??'';
      if (prior && !message[key]?.startsWith(prior)) message[key]=prior+(message[key]??'');
    }
    if (result.finish_reason==='length' || result.finish_reason==='repetition') {
      // Only preserve text. Partial tool calls must be generated again.
      if (message.content || message.reasoning_content)
        turn.draft={role:'assistant',content:message.content??'',reasoning_content:message.reasoning_content??''};
      turn.full=result.usage?.total_tokens>=contextWindow-1;
      if (result.finish_reason==='repetition') turn.repetition=true;
      turn.checkpoint=result.finish_reason==='repetition'?'Repetition':turn.full?'Context full':'Output limit';
      onStatus?.('thinking');
      continue;
    }
    onStatus?.('thinking');
    counts.cycles++;
    if (turn.hasInput) counts.inputs++;
    counts.tokens+=(result.usage?.prompt_tokens??0)+turn.generated;
    // Drop attachments and transient recall data once the model has used them.
    group[0]={role:'user',content:event};
    group.push(result.message);
    if (!log && (turn.prefix || message.content)) onThought?.(turn.prefix+(message.content??''),position);
    for (const call of result.message.tool_calls??[]) {
      const started=performance.now();
      group.push(signal.aborted
        ? {role:'tool',tool_call_id:call.id,content:'Interrupted before execution.'}
        : await executeTool(tools,call,counts,{
            contextCapacity:contextWindow,contextUsed:result.usage?.total_tokens,thoughtTokens:turn.generated,
            continuations:turn.continuations,elapsedMs:Date.now()-turn.started,pendingInputs:pendingInputs().length,
            repetition:!!turn.repetition,repetitionCopies:copies,lastDecision
          }));
      log?.tool(call,group.at(-1),Math.round(performance.now()-started));
    }
    log?.emit('cycle','Cycle complete','Completed',{tokens:turn.generated,ms:Date.now()-turn.started});
    if (JSON.stringify(attention)!==JSON.stringify(memory.inspect().state.attention)) counts.attentionChanges++;
    advance();
    if (context.length>64 || result.usage?.total_tokens>=contextWindow-1)
      context.splice(0,Math.floor(context.length/3));
    if (shouldReload?.()) return;
  }
}

import {model} from './inference.js';
import {executeTool} from './tools.js';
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
  const detail=JSON.stringify({position,state,memories,experiment})+(input ? '\n'+event : '');
  const media=parts.filter(p=>p.type!=='text');
  const content=media.length ? [...media,{type:'text',text:detail}] : detail;
  return {event,content,attention:state.attention,position};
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

// Each RAM-only group holds one input, the response, and all its tool results.
// Evict whole groups so results can never outlive their calls.
export async function think({memory,self,tools,infer,signal,takeInput,onThought,onStatus,shouldReload,
  context=[],contextWindow=model.contextWindow,advance=()=>memory.experience()}) {
  while (!signal.aborted) {
    const {identity,behaviors}=self.active();
    const counts=self.counters();
    const system={role:'system',content:[identity,behaviors,
      'You operate continuously. Only communicate sends a message to Brian. Ordinary output stays in temporary working memory.',
      'Your state and recalled memories are reference data. You can redirect attention with set_state.'
    ].join('\n\n')};
    // Finish a pending cycle before taking another message.
    let group=context.at(-1);
    if (group?.length!==1) {
      const input=takeInput();
      group=[{...currentInput(memory,input,self.inspect().trial),hasInput:!!input,stalls:0,prefix:'',
        started:Date.now(),continuations:0,generated:0}];
      context.push(group);
    }
    const turn=group[0];
    const {event,content,attention,position}=turn;
    const messages=[system,...context.slice(0,-1).flat(),{role:'user',content}];
    if (turn.draft) messages.push(turn.draft);
    const live=onThought && generation();
    let result;
    try {
      for (let wait=1000; ; wait=Math.min(wait*2,30000)) {
        try {
          const current=live && (live.current={
            started:turn.started,continuations:turn.continuations,previous:turn.generated,
            text:(turn.draft?.content??'').slice(-1200),position,capacity:contextWindow,limit:model.maxTokens
          });
          result=await infer(messages,tools,signal,current && ((text,timing)=>{
            if (text) current.text=(current.text+text).slice(-1200);
            if (timing) {
              current.prompt=timing.cache_n+timing.prompt_n;
              current.generated=timing.predicted_n;
            }
          }));
          break;
        } catch (error) {
          if (!error.transient || signal.aborted) throw error;
          onStatus?.('retrying');
          await delay(wait,undefined,{signal});
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error.code!=='context_overflow') throw error;
      if (makeRoom(context,turn)) continue;
      if (!turn.draft) context.pop();
      throw Error('Input exceeds the context window. Try a shorter message or clip.');
    } finally {
      if (live) live.current=null;
    }
    if (signal.aborted) return;
    const message=result.message;
    // Accept either a full prefilled response or just the new suffix.
    let progressed=false;
    for (const key of ['reasoning_content','content']) {
      const prior=turn.draft?.[key]??'';
      if (prior && !message[key]?.startsWith(prior)) message[key]=prior+(message[key]??'');
      if (message[key]?.length>prior.length) progressed=true;
    }
    if (result.finish_reason==='length') {
      // llama.cpp can prefill text or reasoning, never partial tool calls.
      if (progressed) {
        turn.continuations++;
        turn.generated+=result.usage?.completion_tokens??0;
        turn.draft={role:'assistant',content:message.content??'',reasoning_content:message.reasoning_content??''};
        turn.stalls=0;
      }
      onStatus?.(progressed?'thinking':'retrying');
      if (result.usage?.total_tokens>=contextWindow-1 && makeRoom(context,turn)) continue;
      if (!progressed && ++turn.stalls>2)
        throw Object.assign(Error('Generation made no progress. Adjust the output limit.'),{limit:result.limit??model.maxTokens});
      continue;
    }
    onStatus?.('thinking');
    counts.cycles++;
    if (turn.hasInput) counts.inputs++;
    counts.tokens+=result.usage?.total_tokens??0;
    // Drop attachments and transient recall data once the model has used them.
    group[0]={role:'user',content:event};
    group.push(result.message);
    if (turn.prefix || message.content) onThought?.(turn.prefix+(message.content??''),position);
    for (const call of result.message.tool_calls??[]) {
      group.push(signal.aborted
        ? {role:'tool',tool_call_id:call.id,content:'Interrupted before execution.'}
        : await executeTool(tools,call,counts));
    }
    if (JSON.stringify(attention)!==JSON.stringify(memory.inspect().state.attention)) counts.attentionChanges++;
    advance();
    if (context.length>64 || result.usage?.total_tokens>=contextWindow-1)
      context.splice(0,Math.floor(context.length/3));
    if (shouldReload?.()) return;
  }
}

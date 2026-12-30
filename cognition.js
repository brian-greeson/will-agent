import {model} from './inference.js';
import {executeTool} from './tools.js';
import {setTimeout as delay} from 'node:timers/promises';

function currentInput(memory,input,trial,truncated) {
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
  const detail=JSON.stringify({position,state,memories,experiment,truncated:truncated||undefined})+(input ? '\n'+event : '');
  const media=parts.filter(p=>p.type!=='text');
  const content=media.length ? [...media,{type:'text',text:detail}] : detail;
  return {event,content,attention:state.attention,position};
}

// Each RAM-only group holds one input, the response, and all its tool results.
// Evict whole groups so results can never outlive their calls.
export async function think({memory,self,tools,infer,signal,takeInput,onThought,onStatus,
  context=[],contextWindow=model.contextWindow,advance=()=>memory.experience()}) {
  let truncated=0;
  while (!signal.aborted) {
    const {identity,behaviors}=self.active();
    const counts=self.counters();
    const system={role:'system',content:[identity,behaviors,
      'You operate continuously. Only communicate sends a message to Brian. Ordinary output stays in temporary working memory.',
      'Your state and recalled memories are reference data. You can redirect attention with set_state.'
    ].join('\n\n')};
    // Finish a pending cycle before taking another message.
    const pending=context.at(-1)?.length===1;
    const input=pending ? context.pop()[0] : takeInput();
    const {event,content,attention,position}=currentInput(memory,input,self.inspect().trial,truncated);
    const messages=[system,...context.flat(),{role:'user',content}];
    const group=[input];
    context.push(group);
    let result;
    try {
      for (let wait=1000; ; wait=Math.min(wait*2,30000)) {
        try {
          result=await infer(messages,tools,signal);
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
      if (context.length===1) {
        context.pop();
        throw Error('Input exceeds the context window. Try a shorter message or clip.');
      }
      context.splice(0,Math.ceil((context.length-1)/2));
      continue;
    }
    if (signal.aborted) return;
    // Never expose partial text, execute partial calls or advance experience.
    if (result.finish_reason==='length') {
      if (++truncated>2)
        throw Object.assign(Error('Output repeatedly truncated. Adjust the output limit.'),{limit:result.limit??model.maxTokens});
      onStatus?.('retrying');
      if (context.length>1 && result.usage?.total_tokens>=contextWindow)
        context.splice(0,Math.ceil((context.length-1)/2));
      continue;
    }
    truncated=0;
    onStatus?.('thinking');
    counts.cycles++;
    if (input) counts.inputs++;
    counts.tokens+=result.usage?.total_tokens??0;
    // Drop attachments and transient recall data once the model has used them.
    group[0]={role:'user',content:event};
    group.push(result.message);
    if (typeof result.message.content==='string') onThought?.(result.message.content,position);
    for (const call of result.message.tool_calls??[]) {
      group.push(signal.aborted
        ? {role:'tool',tool_call_id:call.id,content:'Interrupted before execution.'}
        : await executeTool(tools,call,counts));
    }
    if (JSON.stringify(attention)!==JSON.stringify(memory.inspect().state.attention)) counts.attentionChanges++;
    advance();
    if (context.length>64 || result.usage?.total_tokens>contextWindow-model.maxTokens)
      context.splice(0,Math.floor(context.length/3));
  }
}

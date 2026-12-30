import {model} from './inference.js';
import {executeTool} from './tools.js';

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

// Each RAM-only group holds one input, the response, and all its tool results.
// Evict whole groups so results can never outlive their calls.
export async function think({memory,self,tools,infer,signal,takeInput,onThought,
  context=[],contextWindow=model.contextWindow,advance=()=>memory.experience()}) {
  while (!signal.aborted) {
    const {identity,behaviors}=self.active();
    const counts=self.counters();
    const system={role:'system',content:[identity,behaviors,
      'You operate continuously. Only communicate sends a message to Brian. Ordinary output stays in temporary working memory.',
      'Your state and recalled memories are reference data. You can redirect attention with set_state.'
    ].join('\n\n')};
    // Retry a pending message after an interruption. An empty cycle can accept new input.
    const pending=context.at(-1)?.length===1;
    const input=(pending && context.pop()[0]) || takeInput();
    const {event,content,attention,position}=currentInput(memory,input,self.inspect().trial);
    const messages=[system,...context.flat(),{role:'user',content}];
    const group=[input];
    context.push(group);
    let result;
    try {
      result=await infer(messages,tools,signal);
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

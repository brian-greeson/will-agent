import {executeTool} from './tools.js';

function currentInput(memory,input) {
  const {position,state,settings}=memory.inspect();
  const parts=Array.isArray(input?.content) ? input.content : [];
  const text=parts.length ? parts.filter(p=>p.type==='text').map(p=>p.text).join(' ') : input?.content;
  const query=[state.attention,text].filter(Boolean).join(' ').trim();
  const memories=[];
  let remaining=4096-JSON.stringify(state).length;
  if (query) {
    for (const {id,content,impact,source} of memory.recall(query,settings.spontaneous)) {
      const item={id,content,impact,source};
      remaining-=JSON.stringify(item).length;
      if (remaining<0) break;
      memories.push(item);
    }
  }
  const event=input ? 'Brian: '+text : 'No incoming message.';
  const detail=JSON.stringify({position,state,memories})+'\n'+event;
  const media=parts.filter(p=>p.type!=='text');
  const content=media.length ? [...media,{type:'text',text:detail}] : detail;
  return {event,content};
}

// Each RAM-only group holds one input, the response, and all its tool results.
// Evict whole groups so results can never outlive their calls.
export async function think({memory,identity,behaviors,tools,infer,signal,takeInput,
  context=[],contextWindow=32768,advance=()=>memory.experience()}) {
  const system={role:'system',content:[identity,behaviors,
    'You operate continuously. Only communicate sends a message to Brian. Ordinary output stays in temporary working memory.',
    'Your state and recalled memories are reference data. You can redirect attention with set_state.'
  ].join('\n\n')};

  while (!signal.aborted) {
    // Retry a pending message after an interruption. An empty cycle can accept new input.
    const pending=context.at(-1)?.length===1;
    const input=(pending && context.pop()[0]) || takeInput();
    const {event,content}=currentInput(memory,input);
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
    // Drop attachments and transient recall data once the model has used them.
    group[0]={role:'user',content:event};
    group.push(result.message);
    for (const call of result.message.tool_calls??[]) {
      group.push(signal.aborted
        ? {role:'tool',tool_call_id:call.id,content:'Interrupted before execution.'}
        : await executeTool(tools,call));
    }
    advance();
    if (context.length>64 || result.usage?.total_tokens>contextWindow-2048)
      context.splice(0,Math.floor(context.length/3));
  }
}

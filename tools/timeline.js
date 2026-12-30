// Observation stays outside the prompt and the memory database. Use the
// thought channel's position envelope to carry a cycle ID and event metadata.
const groups={
  memory:['remember','recall','review_history','reinforce','revise','forget','associate','configure_memory'],
  attention:['set_state','remove_state'],
  identity:['experiment','adopt_change','discard_change'],
  messages:['communicate']
};
export function timeline(send,turn) {
  const cycle=turn.started, position=turn.position;
  function emit(category,title,text,extra={}) {
    if (!text?.trim()) return;
    try { send(text,{position,cycle,category,title,...extra}); }
    catch { /* A missing observer cannot halt a cycle. */ }
  }
  function begin(input) {
    if (turn.report?.possibleStagnation || turn.report?.coolingMatches)
      emit('attention','Experience summary',JSON.stringify(turn.report));
    if (turn.attentionShift) emit('attention','Attention shift',turn.attentionShift.reason+' · '+turn.attentionShift.focus);
    if (input) emit('messages','Brian → Will',turn.event.slice(7)||'Media attachment');
    if (turn.recalled?.length) emit('memory','Spontaneous recall',
      turn.recalled.map(m=>'#'+m.id+' · '+m.content).join('\n'),{ids:turn.recalled.map(m=>m.id)});
  }
  // Store new deltas only. Continuation prefills never become new events.
  let channel,buffer='',tokens=0,last=0;
  function flush() {
    if (buffer) emit(channel,channel==='reasoning'?'Reasoning':'Unspoken thought',buffer,{tokens});
    buffer=''; tokens=0;
  }
  function delta(current,text,reasoning,count) {
    for (const [type,part] of [['reasoning',reasoning],['thoughts',text]]) {
      if (!part) continue;
      if (type!==channel) flush();
      channel=type;
      buffer+=part;
      if (count) tokens+=Math.max(0,count-last);
      if (buffer.length>=4096) flush();
      current.preview=buffer;
      current.channel=channel;
    }
    if (count) last=count;
  }
  function tool(call,result,ms) {
    const args=call.function?.arguments;
    const name=String(call.function?.name || 'Unknown tool').replaceAll('\0','�').slice(0,128);
    let input,output;
    try { input=JSON.parse(args); } catch {}
    try { output=JSON.parse(result.content); } catch {}
    const category=Object.keys(groups).find(k=>groups[k].includes(name))??'tools';
    const failed=result.content.startsWith('Tool error:') || result.content.startsWith('Interrupted');
    const ids=category==='memory'?[...new Set([input?.id,input?.a,input?.b,input?.start,
      ...(Array.isArray(output)?output:[output]).map(m=>m?.id)].filter(Number.isSafeInteger))]:[];
    const fmt=(obj,raw)=>{
      try { return obj==null?raw:JSON.stringify(obj,null,2); } catch { return raw; }
    };
    const body='Arguments\n'+fmt(input,args)+'\n\nResult\n'+fmt(output,result.content);
    emit(category,name==='communicate'?'Will → Brian':name,body,{tool:name,ms,ids,failed});
  }
  return {emit,begin,delta,flush,tool};
}

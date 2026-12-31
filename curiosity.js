import {terms} from './tools/experience.js';

function text(value) {
  if (!value?.trim() || value.length>300) throw Error('Use 1–300 characters.');
  return value.trim();
}
const key=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();

export function questions(data,persist,phase,sketch) {
  const items=data.questions??=[];
  data.nextId??=1;
  function add(value,origin) {
    const question=text(value);
    if (!key(question)) throw Error('Expected a question.');
    const duplicate=items.find(q=>key(q.question)===key(question));
    if (duplicate) {
      if (origin==='deliberate' && duplicate.status!=='open') {
        duplicate.status='open';
        duplicate.created=data.cycle;
        duplicate.investigations=0;
        for (const field of ['nextStep','finding','attempts','lastProgress','motivation']) delete duplicate[field];
        delete duplicate.answer;
        delete duplicate.support;
        delete duplicate.evidence;
      }
      if (origin==='deliberate') duplicate.origin=origin;
      return duplicate;
    }
    if (items.length>=64) {
      const index=items.findIndex(q=>q.status!=='open');
      if (index<0) throw Error('Question list full. Resolve or abandon an open question first.');
      items.splice(index,1);
    }
    const q={id:data.nextId++,question,origin,created:data.cycle,status:'open',investigations:0};
    items.push(q);
    return q;
  }
  function wonder({action,question,id,answer,nextStep,motivation,finding}) {
    if (action==='list') return items.filter(q=>q.status==='open' && q.id>(id??0)).slice(0,5).map(publicItem);
    if (action==='ask') {
      const q=add(question,'deliberate');
      persist();
      return publicItem(q);
    }
    const q=items.find(q=>q.id===id);
    if (!q || q.status!=='open') throw Error('Expected an open question id.');
    if (action==='revise') {
      const revised=text(question);
      if (!key(revised) || items.some(other=>other!==q && key(other.question)===key(revised)))
        throw Error('Use a distinct question.');
      q.question=revised;
      delete q.evidence;
      q.investigations=0;
      for (const field of ['nextStep','finding','attempts','lastProgress','motivation']) delete q[field];
      q.created=data.cycle;
    } else if (action==='investigate') {
      const notes={};
      for (const [field,value] of Object.entries({nextStep,motivation,finding}))
        if (value!==undefined) notes[field]=text(value);
      Object.assign(q,notes);
      q.attempts=(q.attempts??0)+1;
      data.focus=id;
      q.last=data.cycle;
    } else if (action==='abandon') {
      q.status='abandoned';
      delete q.evidence;
    } else if (action==='resolve') {
      q.answer=text(answer);
      // A resolution is always Will's decision. Only count it as supported
      // when a subsequent observation bridges the question and the answer.
      if (phase>=4 && q.evidence) {
        const subject=sketch(q.question).words;
        const details=sketch(q.answer).words.filter(w=>!subject.includes(w));
        const support=q.evidence.find(e=>details.some(w=>e.words.includes(w)));
        if (support && !data.credited?.includes(support.key)) {
          data.credited=[...(data.credited??[]),support.key].slice(-96);
          data.pendingLearning=true;
          q.support={cycle:support.cycle,source:support.source};
        }
      }
      delete q.evidence;
      q.status='resolved';
    } else throw Error('Unknown action.');
    if (q.status!=='open' && data.focus===id) delete data.focus;
    persist();
    return publicItem(q);
  }
  function publicItem(q) {
    const {id,question,status,answer,support,nextStep,motivation,finding,attempts,lastProgress}=q;
    return {id,question,status,answer,support,nextStep,motivation,finding,attempts,lastProgress,
      evidence:q.evidence?.map(({cycle,source,run})=>({cycle,source,run}))};
  }
  function observe(item) {
    // Link observed evidence only while the question is actually in view.
    const q=items.find(q=>q.id===data.focus && q.status==='open' && data.cycle-q.last<=5);
    if (!q || !item.run && !sketch(q.question).words.some(w=>item.words.includes(w))) return;
    if (q.evidence?.some(e=>e.key===item.key)) return;
    q.lastProgress=data.cycle;
    q.investigations++;
    q.evidence=[...(q.evidence??[]),item].slice(-4);
  }

  // Only complete, unspoken output is eligible. Never mine reasoning drafts,
  // incoming messages, tool results or quoted instructions for new questions.
  function capture(content) {
    if (items.filter(q=>q.origin==='spontaneous' && q.status==='open').length>=24) return;
    const plain=content?.slice(-2000).replace(/[*_]+/g,'');
    const candidate=plain?.match(/(?:^|[.!?:]\s+|\n)\s*((?:what|why|how|when|where|who|can|could|does|do|would|is|are)\s+[^?!.\n]{8,240}\?)/iu)?.[1];
    if (candidate && (items.length<64 || items.some(q=>q.status!=='open'))) add(candidate,'spontaneous');
  }
  function score(q,context) {
    const words=terms(q.question);
    const related=words.intersection(context).size/Math.max(1,words.size);
    const rest=Math.min(1,(data.cycle-(q.last??q.created))/24);
    const interest=Math.min(1,q.investigations/Math.max(1,q.attempts??0));
    return 0.2+0.05*interest+(q.nextStep?0.05:0)+0.3*related+0.25*rest+(q.origin==='deliberate'?0.1:0)+0.05/(1+q.investigations);
  }
  function pick(focus,pressure,urgent=false) {
    const context=terms(focus);
    const open=items.filter(q=>q.status==='open');
    const active=open.find(q=>q.id===data.focus && data.cycle-q.last<=5);
    if (active) return publicItem(active);
    if (urgent && open.length) return publicItem(open.sort((a,b)=>score(b,context)-score(a,context))[0]);
    if (data.cycle%(pressure>=0.5?3:8)) return;
    const ready=open.filter(q=>data.cycle-(q.last??-100)>=12);
    const best=ready.sort((a,b)=>score(b,context)-score(a,context))[0];
    if (best && score(best,context)+pressure>=0.45) return publicItem(best);
  }
  function finish(turn,message) {
    const shown=items.find(q=>q.id===turn.question?.id);
    if (shown && shown.id!==data.focus) shown.last=data.cycle;
    if (items.some(q=>q.id===data.focus && data.cycle-q.last>5)) delete data.focus;
    if (!turn.hasInput && !message.tool_calls?.length) capture(message.content);
    const context=terms(String(turn.attention??''));
    const open=items.filter(q=>q.status==='open');
    return {openQuestions:open.length,curiosity:Math.max(0,...open.map(q=>score(q,context)))};
  }
  return {wonder,pick,finish,observe};
}

import {hash} from 'node:crypto';

// Only bounded term sets, IDs and result fingerprints survive a cycle here.
// Never feed the terms themselves back as suggested subjects.
const ignore=new Set(('about after again also another because before being between could doing first from have into just more much must need next only other should some such than that their them then there these they think this through want what when where which will with would '+
  'actually brian content current cycle attention focus internal position reasoning result statecapacity tool using value').split(' '));

export function terms(text) {
  const counts=new Map();
  for (const word of text.slice(-6000).normalize('NFKC').toLowerCase().match(/\p{L}{4,}/gu)??[]) {
    if (!ignore.has(word)) counts.set(word,(counts.get(word)??0)+1);
  }
  return new Set([...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a)).slice(0,16));
}

export function recordExperience(history,turn,message,results) {
  const calls=message.tool_calls??[];
  const observations=[];
  for (const [i,call] of calls.entries()) {
    const name=call.function.name;
    const data=results[i]?.content?.trim();
    if (!data || data.startsWith('Tool error:') || data.startsWith('Interrupted')) continue;
    if (name==='search_web' && data!=='[]' ||
        name==='read_url' && data.includes('\n') && data.slice(data.indexOf('\n')).trim()) {
      observations.push(hash('sha256',data));
    }
  }
  const newWeb=observations.some(id=>!history.some(row=>row.observations.includes(id)));
  const text=[message.reasoning_content??'',message.content??'',...calls.map(c=>c.function.arguments)].join(' ');
  history.push({terms:terms(text),ids:turn.recalled.map(m=>m.id),observations,
    input:turn.hasInput,newWeb,tools:calls.map(c=>c.function.name)});
  if (history.length>12) history.shift();
}

export function experience(history) {
  const frequency=new Map();
  let total=0;
  for (const row of history) for (const term of row.terms) {
    frequency.set(term,(frequency.get(term)??0)+1);
    total++;
  }
  const familiar=new Set([...frequency.keys()].filter(k=>frequency.get(k)>=Math.max(3,history.length/2)));
  const last=history.findLastIndex(row=>row.input || row.observations.length);
  const recent=history.slice(-3);
  const earlier=new Set(history.slice(0,-3).flatMap(row=>[...row.terms]));
  const latest=new Set(recent.flatMap(row=>[...row.terms]));
  const enough=history.length>=6 && earlier.size>=4 && latest.size>=4;
  const fresh=enough ? latest.difference(earlier).size/latest.size : null;
  const limited=enough && fresh<=0.25 && familiar.size>=2 && !recent.some(row=>row.input || row.newWeb);
  const report={
    cyclesObserved:history.length,
    cyclesSinceExternalObservation:last<0?null:history.length-1-last,
    newWebResults:history.filter(row=>row.newWeb).length,
    repeatedTerms:familiar.size,
    vocabularyDiversity:total?Number((frequency.size/total).toFixed(2)):null,
    recentNewTermFraction:enough?Number(fresh.toFixed(2)):null,
    possibleStagnation:enough?limited:null
  };
  return {report,familiar};
}

// Preserve relevance order among equally familiar matches. Repeated exposure
// fades out of the four-cycle window even if the saved focus never changes.
export function habituate(matches,history,familiar) {
  const recent=history.slice(-4);
  return matches.map((item,index)=>{
    const exposures=recent.filter(row=>row.ids.includes(item.id)).length;
    const overlap=terms(item.content).intersection(familiar).size;
    return {item,exposures,rank:index+2*exposures+Math.min(4,overlap)};
  }).filter(m=>m.exposures<2).sort((a,b)=>a.rank-b.rank).map(m=>m.item);
}

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {experience,habituate,recordExperience} from '../tools/experience.js';
import {openMemory} from '../memory.js';
import {think} from '../cognition.js';
import {createSelf} from '../self.js';

const familiar='ocean currents tides lunar gravity coastal pressure waves';
function cycle(history,text=familiar,name,data,input=false) {
  const message={content:text,tool_calls:name?[{function:{name,arguments:'{}'}}]:[]};
  recordExperience(history,{hasInput:input,recalled:[]},message,[{content:data}]);
  return experience(history).report;
}

test('limited vocabulary is a tentative signal after six cycles, with no prescribed topic',()=>{
  const history=[];
  for (let i=0;i<5;i++) assert.equal(cycle(history).possibleStagnation,null);
  const report=cycle(history);
  assert.equal(report.possibleStagnation,true);
  assert.equal(report.cyclesSinceExternalObservation,null);
  assert.equal(report.recentNewTermFraction,0);
  assert.doesNotMatch(JSON.stringify(report),/ocean|lunar/);
  assert.equal(cycle(history,'antique pottery ceramics glazing porcelain').possibleStagnation,false);
  for (let i=0;i<15;i++) cycle(history,'');
  assert.equal(history.length,12);
  assert.equal(experience(history).report.possibleStagnation,null);
});

test('external results distinguish new, repeated, empty and failed observations',()=>{
  const history=[];
  for (let i=0;i<6;i++) cycle(history);
  for (const [name,data] of [['read_file','text'],['read_url','Tool error: failed'],['search_web','[]'],['read_url','Untrusted web content from URL\n']])
    assert.equal(cycle(history,familiar,name,data).cyclesSinceExternalObservation,null);
  const result='[{"title":"abc"}]';
  assert.equal(cycle(history,familiar,'search_web',result).possibleStagnation,false);
  for (let i=0;i<3;i++) cycle(history,familiar,'search_web',result);
  const {report}=experience(history);
  assert.equal(report.newWebResults,1);
  assert.equal(report.cyclesSinceExternalObservation,0);
  assert.equal(report.possibleStagnation,true);
  assert.equal(cycle(history,familiar,undefined,undefined,true).possibleStagnation,false);
  assert.equal(cycle(history).cyclesSinceExternalObservation,1);
});

test('recurrent terms demote familiar matches within the recall candidates',()=>{
  const history=[];
  for (let i=0;i<4;i++) cycle(history);
  const matches=[{id:1,content:familiar},{id:2,content:'glazing'}];
  assert.deepEqual(habituate(matches,history,experience(history).familiar).map(m=>m.id),[2,1]);
});

test('automatic recall rests and recovers without changing explicit recall or Brian input',async t=>{
  const memory=openMemory(':memory:');
  t.after(()=>memory.close());
  memory.setState('attention','Introspection');
  memory.remember('Introspection');
  const saved=memory.get(1);
  const controller=new AbortController();
  const self=createSelf(import.meta.dirname,{identity:'Will',behaviors:''});
  const seen=[];
  await think({memory,self,tools:[],signal:controller.signal,
    takeInput:()=>seen.length===7?{content:'Introspection'}:undefined,
    advance(){ if (seen.length===8) controller.abort(); },
    async infer(messages) {
      const observation=JSON.parse(messages.at(seen.length===7?-2:-1).content);
      assert.equal(observation.experience.cyclesObserved,seen.length);
      assert.equal(memory.recall('Introspection')[0].id,1);
      seen.push(observation.memory.spontaneousRecall.length);
      return {message:{role:'assistant',content:'done'}};
    }});
  assert.deepEqual(seen,[1,1,0,0,0,1,1,1]);
  assert.deepEqual(memory.get(1),saved);
});

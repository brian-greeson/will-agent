import {model, models, compactionFor, parseInput, clearAttachments} from './models.js';
import {withServer} from './server.js';
import {createStore} from './storage.js';
import {cognition} from './extensions/cognition.js';
import {createInterface} from 'node:readline/promises';
import {BACKGROUND_CONTEXT as ctx} from '@earendil-works/chord/context';
import {AgentDoc,AssistantEntry,createRegistry,defineExtension,Harness,section} from '@earendil-works/pi-durable';

const store = createStore();
export async function connect(store, selected = model, modelsForSession = models) {
 const state=store.readConfig();
 const registry=createRegistry();
 const sections=['identity','behaviors'].map(key=>section(key,()=>state[key],{tag:false}));
 const storage=await store.openStorage();
 let memory, harness;
 try {
  memory=store.openMemory();
  registry.install(defineExtension({name:'will',sections,...cognition(memory)}));
  harness=await Harness.open(storage,{
   models:modelsForSession,registry,
   settings:{compaction:compactionFor(selected)}
  },ctx);
  harness.closed.then(memory.close);
  const desired={provider:selected.provider,modelId:selected.id};
  const root=await harness.root(ctx,{agent:{model:desired}});
  // root() uses its options only on first creation. Keep the same conversation on model changes.
  const {model:current}=await harness.snapshot(AgentDoc,root.id,ctx);
  if(current?.provider!==desired.provider || current?.modelId!==desired.modelId)
   await root.configure({model:desired},ctx);
  return {state,memory,harness,root,close:()=>harness.close(ctx)};
 } catch(error) {
  if(harness) await harness.close(ctx);
  else { memory?.close(); await storage.close(ctx); }
  throw error;
 }
}

let session;
const help = `/state           Inspect Will's internal state and memory settings
/recall [words]  Browse or search memories without reinforcing them
/snapshot NAME   Save conversation, memory, state, identity and behavior
/snapshots       List saved snapshots
/restore NAME    Replace the current state without saving it (requires confirmation)
/delete-snapshot NAME    Delete a snapshot permanently (requires confirmation)
/exit            Quit`;

async function command(line,term,signal) {
 const [cmd,name,...extra]=line.split(/\s+/);
 switch(cmd) {
  case '/help': console.log(help); break;
  case '/state': console.dir(session.memory.inspect(),{depth:null}); break;
  case '/recall': console.dir(session.memory.recall(line.slice(cmd.length).trim()),{depth:null}); break;
  case '/snapshot':
   if(!name || extra.length) throw Error('Usage: /snapshot NAME');
   await store.save(name,session.state);
   console.log('Saved snapshot '+name+'.');
   break;
  case '/delete-snapshot':
   if(!name || extra.length) throw Error('Usage: /delete-snapshot NAME');
   if(await term.question('Permanently delete snapshot? Type its name to confirm: ',{signal})!==name) {
    console.log('Deletion cancelled.');
    break;
   }
   store.deleteSnapshot(name);
   console.log('Deleted snapshot '+name+'.');
   break;
  case '/restore': {
   if(!name || extra.length) throw Error('Usage: /restore NAME');
   const target=store.load(name);
   if(await term.question('Replace conversation, memory, state, identity and behavior without backup? Type the snapshot name to confirm: ',{signal})!==name) {
    console.log('Restore cancelled.');
    break;
   }
   const previous=store.readConfig();
   if(previous.identity!==session.state.identity || previous.behaviors!==session.state.behaviors)
    throw Error('Configuration changed on disk. Restart Will before restoring.');
   signal.throwIfAborted();
   await session.close();
   session=null;
   try {
    session=await store.restore(target,()=>connect(store));
   } catch(error) {
    if(store.pendingRestore()) throw error;
    session=await connect(store);
    throw Error('Restore cancelled. Original state recovered. '+error.message);
   }
   console.log('Restored '+name+'.');
   break;
  }
  case '/snapshots': {
   if(name) throw Error('Usage: /snapshots');
   const items=store.list();
   if(!items.length) console.log('No snapshots yet.');
   for(const item of items) console.log(item.name+'  '+item.created);
   break;
  }
  default: throw Error('Unknown command. Type /help.');
 }
}
export async function submitInput(root,content,signal) {
 signal.throwIfAborted();
 const sub=await root.submit({type:'input',content},ctx);
 // Aborting only the wait leaves the durable task running.
 let stopping;
 function stop() {
  stopping=root.abort(ctx,{background:true}).catch(error=>console.error(error.message));
 }
 if(signal.aborted) stop();
 else signal.addEventListener('abort',stop,{once:true});
 try {
  return await sub.wait(ctx);
 } finally {
  signal.removeEventListener('abort',stop);
  await stopping;
 }
}

async function runAgent(signal) {
 store.recover();
 session = await connect(store);
 const term=createInterface({input:process.stdin,output:process.stdout});
 term.on('SIGINT',()=>process.emit('SIGINT'));
 try{
  console.log('Will • '+model.name+' • '+model.contextWindow+' tokens • Pi Durable • /image "photo.jpg" question • /audio "clip.wav" question • /help • /exit');
  console.log('Images persist in the Gemma database. Audio is attached for the current turn only.');
  while(!signal.aborted){
   let line;
   try{line=(await term.question('Brian > ', {signal})).trim()}catch{break}
   if(line==='/exit')break;
   if(!line)continue;
   try{
    if(line.startsWith('/') && !/^\/(image|audio)\b/.test(line)) {
     await command(line,term,signal);
     continue;
    }
    const {root}=session;
    const content=await parseInput(line);
    const r=await submitInput(root,content,signal);
    if(signal.aborted) break;
    if(r.status==='done'&&r.type==='input'){
     const answer=await root.commit(tx=>tx.entry(AssistantEntry,r.answer),ctx);
     console.log('Will >',answer?.model?.flatMap(m=>m.content||[m]).filter(p=>p.type==='text').map(p=>p.text).join('\n')||'No text returned.');
    }else console.dir(r,{depth:3});
   }catch(e){console.error(e.message);if(!session) break}finally{clearAttachments()}
  }
 }finally{term.close();await session?.close()}
}

if (import.meta.main) try {
  await withServer(model, runAgent);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

import {createInterface} from 'node:readline';
import {stripVTControlCharacters} from 'node:util';
import {think} from './cognition.js';
import {infer,model,parseInput} from './inference.js';
import {withServer} from './server.js';
import {createStore} from './storage.js';
import {createTools} from './tools.js';
import {createSelf} from './self.js';

const help=`/pause  /resume  /status  /exit
/state           Inspect internal state and memory settings
/self            Inspect the active experiment and activity counters
/self on|off     Allow or block changes for this session (off discards the trial)
/self discard    Cancel the current experiment
/recall [words]  Browse or search memories
/snapshot NAME   Save memory, state, identity and behavior
/snapshots       List manual snapshots
/restore NAME    Replace saved state and clear temporary context
/delete-snapshot NAME
/image "path" [question]  /audio "path" [question]`;

async function run(signal,introduction) {
  const store=createStore();
  store.recover();
  const term=createInterface({input:process.stdin,output:process.stdout,historySize:0,prompt:'Brian > '});
  term.on('SIGINT',()=>term.close());
  signal.addEventListener('abort',()=>term.close(),{once:true});
  const queue=[];
  if (introduction) queue.push({role:'user',content:introduction});
  let editing=process.env.WILL_SELF_EDIT!=='0';
  let paused=false, controller, running, confirmation, session;

  function communicate(message) {
    if (term.terminal) { process.stdout.clearLine(0); process.stdout.cursorTo(0); }
    console.log('Will >',stripVTControlCharacters(message));
    if (term.terminal) term.prompt(true);
  }
  function open() {
    const config=store.readConfig();
    const memory=store.open();
    const self=createSelf(import.meta.dirname,config,editing);
    return {config,memory,self,context:[],...createTools(memory,communicate,self),close:memory.close};
  }
  function start() {
    if (paused || controller || signal.aborted || !session) return;
    controller=new AbortController();
    const stop=AbortSignal.any([signal,controller.signal]);
    running=think({...session,...session.config,infer,signal:stop,
      contextWindow:model.contextWindow,takeInput:()=>queue.shift()})
      .catch(error=>{
        if (stop.aborted) return;
        paused=true;
        console.error('Paused:',error.message,'Use /resume to retry.');
      })
      .finally(()=>{controller=undefined;});
  }
  async function interrupt() {
    controller?.abort();
    await running;
  }

  async function handle(line) {
    if (confirmation) {
      const {cmd,name}=confirmation;
      confirmation=undefined;
      if (line!==name) return console.log('Cancelled.');
      if (cmd==='/delete-snapshot') {
        store.deleteSnapshot(name);
        return console.log('Deleted snapshot '+name+'.');
      }
      const target=store.load(name);
      const disk=store.readConfig();
      if (disk.identity!==session.config.identity || disk.behaviors!==session.config.behaviors)
        throw Error('Configuration changed on disk. Restart before restoring.');
      await interrupt();
      const context=session.context;
      session.close();
      session=null;
      try {
        session=await store.restore(target,open);
      } catch(error) {
        if (!store.pendingRestore()) session={...open(),context};
        throw error;
      }
      queue.length=0;
      return console.log('Restored '+name+'.');
    }
    const [cmd,name,...extra]=line.split(/\s+/);
    switch(cmd) {
      case '/help': return console.log(help);
      case '/pause': paused=true; await interrupt(); return console.log('Paused.');
      case '/resume': paused=false; return console.log('Running.');
      case '/status': return console.log(paused?'Paused':'Running','•',queue.length,'queued •',session.context.length,'cycles in RAM');
      case '/state': return console.dir(session.memory.inspect(),{depth:null});
      case '/self':
        if (extra.length || (name && !['on','off','discard'].includes(name)))
          throw Error('Usage: /self [on|off|discard]');
        if (name) {
          await interrupt();
          if (name==='discard') session.self.discard();
          else { editing=name==='on'; session.self.setEnabled(editing); }
        }
        return console.dir(session.self.inspect(),{depth:null});
      case '/recall': return console.dir(session.memory.recall(line.slice(cmd.length).trim()),{depth:null});
      case '/snapshots': return console.table(store.list());
      case '/snapshot':
        if (!name || extra.length) throw Error('Usage: /snapshot NAME');
        await interrupt();
        await store.save(name,session.config);
        return console.log('Saved snapshot '+name+'.');
      case '/restore':
      case '/delete-snapshot':
        if (!name || extra.length) throw Error('Usage: '+cmd+' NAME');
        store.load(name);
        confirmation={cmd,name};
        return console.log((cmd==='/restore'?'Replace memory and configuration without backup and clear pending input?':'Permanently delete snapshot?')+' Type its name to confirm.');
      default:
        if (line.startsWith('/') && !/^\/(image|audio)\b/.test(line)) throw Error('Unknown command. Type /help.');
        if (queue.length>=16) throw Error('Input queue full. Try again after Will catches up.');
        queue.push({role:'user',content:await parseInput(line)});
        await interrupt();
    }
  }

  try {
    session=open();
    console.log('Will • '+model.id+' • '+model.contextWindow+' tokens • continuous • /help');
    start();
    term.prompt();
    for await (const input of term) {
      const line=input.trim();
      if (line==='/exit' || signal.aborted) break;
      try { if (line || confirmation) await handle(line); }
      catch(error) { if (!session) throw error; console.error(error.message); }
      start();
      term.prompt();
    }
  } finally {
    term.close();
    await interrupt();
    session?.close();
  }
}

if (import.meta.main) try {
  let introduction;
  if (process.argv.includes('--introduce')) {
    const term=createInterface({input:process.stdin,output:process.stdout,historySize:0,prompt:'Brian > '});
    console.log('Enter your introduction to start Will, or /exit to cancel.');
    term.on('SIGINT',()=>term.close());
    term.prompt();
    for await (const input of term) {
      const line=input.trim();
      if (line==='/exit') break;
      if (line && !line.startsWith('/')) { introduction=line; break; }
      console.log('Enter a message or /exit.');
      term.prompt();
    }
    term.close();
  }
  if (introduction || !process.argv.includes('--introduce'))
    await withServer(model,signal=>run(signal,introduction));
} catch (error) {
  console.error(error.message);
  process.exitCode=1;
}

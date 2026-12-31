import {createInterface} from 'node:readline';
import {stripVTControlCharacters} from 'node:util';
import {observe} from './observe.js';
import {think} from './cognition.js';
import {infer,model,parseInput} from './inference.js';
import {withServer} from './server.js';
import {createStore} from './storage.js';
import {createTools} from './tools.js';
import {createSelf} from './self.js';
import {loadRevision} from './reload.js';

const help=`/pause  /resume  /status  /exit
/reload          Reload cognition, inference and tools between cycles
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

async function run(signal) {
  const store=createStore();
  store.recover();
  const term=createInterface({input:process.stdin,output:process.stdout,historySize:0,prompt:'Brian > '});
  term.on('SIGINT',()=>term.close());
  signal.addEventListener('abort',()=>term.close(),{once:true});
  const queue=[];
  let code={think,infer,parseInput,model,createTools}, reload=false;
  let live,reloadResult;
  const toolOptions={
    data:process.env.WILL_DB?undefined:'/models/agents/will',
    reload(){reload=true; live?.reload('pending');}
  };
  let editing=process.env.WILL_SELF_EDIT!=='0';
  let state='thinking', failedLimit, controller, running, confirmation, session;

  function status(next) {
    if (state===next) return;
    state=next;
    live?.status(next);
  }

  function communicate(message) {
    if (live) return live.message(stripVTControlCharacters(message));
    if (term.terminal) { process.stdout.clearLine(0); process.stdout.cursorTo(0); }
    console.log('Will >',stripVTControlCharacters(message));
    if (term.terminal) term.prompt(true);
    return 'terminal';
  }
  function open() {
    const config=store.readConfig();
    const memory=store.open();
    const self=createSelf(import.meta.dirname,config,editing,memory.revisions);
    return {config,memory,self,context:[],...code.createTools(memory,communicate,self,toolOptions),close:memory.close};
  }
  async function cycles(stop) {
    while (!stop.aborted) {
      // A paused or failed generation still owns its draft until it finishes.
      if (reload && session.context.at(-1)?.length!==1) {
        try {
          const next=await loadRevision(model);
          const {tools,advance}=next.createTools(session.memory,communicate,session.self,toolOptions);
          if (!Array.isArray(tools) || !tools.length || tools.some(t=>typeof t.execute!=='function') ||
              typeof advance!=='function') throw Error('Invalid tool set.');
          Object.assign(session,{tools,advance});
          code=next;
          reloadResult='Reload applied. Verify the changed behavior.';
          live?.reload('applied');
          console.error('Reloaded cognition, inference and tools.');
        } catch(error) {
          reloadResult='Reload rejected. Previous code remains active. Inspect edits and undo if needed.';
          live?.reload('failed');
          console.error('Reload rejected:',error.message);
        }
        reload=false;
      }
      await code.think({...session,infer:code.infer,signal:stop,shouldReload:()=>reload,takeReload:()=>{const status=reloadResult; reloadResult=undefined; return status;},
        onStatus:status,onThought:live?.thought,contextWindow:model.contextWindow,takeInput:()=>queue.shift(),pendingInputs:()=>queue});
    }
  }
  function start() {
    if (state==='paused' || state==='failed' || controller || signal.aborted || !session) return;
    status('thinking');
    controller=new AbortController();
    const stop=AbortSignal.any([signal,controller.signal]);
    running=cycles(stop)
      .catch(error=>{
        if (stop.aborted) return;
        failedLimit=error.limit;
        status('failed');
        console.error('Failed:',error.message,'Use /resume to retry.');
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
      live?.status(state);
      queue.length=0;
      return console.log('Restored '+name+'.');
    }
    const [cmd,name,...extra]=line.split(/\s+/);
    switch(cmd) {
      case '/help': return console.log(help);
      case '/reload':
        reload=true;
        live?.reload('pending');
        return console.log('Reload queued for the next cycle.');
      case '/pause': status('paused'); await interrupt(); return console.log('Paused.');
      case '/resume': if (!controller) status('thinking'); return console.log(state);
      case '/status': return console.log(state,'•',queue.length,'queued •',session.context.length,'cycles in RAM');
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
        queue.push({role:'user',content:await code.parseInput(line)});
    }
  }

  const recovery=setInterval(()=>{
    if (state==='failed' && failedLimit && failedLimit!==code.model.maxTokens) {
      status('thinking');
      start();
    }
  },1000);
  try {
    session=open();
    live=observe(process.env.WILL_OBSERVE_SOCKET,()=>session?.memory.drives?.classifier);
    live?.status(state);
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
    clearInterval(recovery);
    term.close();
    await interrupt();
    live?.close();
    session?.close();
  }
}

if (import.meta.main) try {
  // A staged size must not change the live slot during hot reload.
  process.env.WILL_CONTEXT_SIZE=String(model.contextWindow);
  await withServer(model,run);
} catch (error) {
  console.error(error.message);
  process.exitCode=1;
}

import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const runner=fileURLToPath(new URL('./simulate.js',import.meta.url));
function simulate(program,start,steps) {
  if (program.length>512) throw Error('Program too large.');
  return new Promise((resolve,reject)=>{
    const child=execFile(process.execPath,[
      '--permission','--allow-fs-read='+runner,'--max-old-space-size=32',runner
    ],{env:{},cwd:import.meta.dirname,timeout:2000,killSignal:'SIGKILL',maxBuffer:16384},(error,stdout)=>{
      if (error) return reject(Error('Simulation failed or timed out.'));
      try {
        const result=JSON.parse(stdout);
        if (result.error) throw Error(result.error);
        resolve(result.series);
      } catch (err) { reject(err); }
    });
    child.stdin.on('error',reject);
    child.stdin.end(JSON.stringify({program,start,steps}));
  });
}

export function laboratory(data,persist) {
  const runs=data.runs??=[];
  return async ({action,id,project,program,start=0,steps=10,expected,confidence})=>{
    if (action==='history') return runs.filter(r=>!project || r.project===project)
      .slice(-5).map(({id,project,actual,matched})=>({id,project,actual,matched}));
    if (action==='read') {
      const run=runs.find(r=>r.id===id);
      if (!run) throw Error('Unknown run.');
      return run;
    }
    if (id!==undefined) {
      const prior=runs.find(r=>r.id===id);
      if (!prior) throw Error('Unknown base run.');
      project??=prior.project;
      program??=prior.program;
    }
    if (!project?.trim() || project.length>80 || !program || expected===undefined || confidence===undefined)
      throw Error('Supply project (1–80 characters), program, expected final value and confidence.');
    const series=await simulate(program,start,steps);
    const actual=series.at(-1);
    const matched=Math.abs(expected-actual)<=1e-9*Math.max(1,Math.abs(actual));
    const run={...(id && {basedOn:id}),id:(runs.at(-1)?.id??0)+1,project,program,start,steps,expected,confidence,
      actual,matched,series};
    runs.push(run);
    if (runs.length>32) runs.shift();
    persist();
    return run;
  };
}

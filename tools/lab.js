import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const runner=fileURLToPath(new URL('./simulate.js',import.meta.url));
function simulate(program,start,steps,variables) {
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
    child.stdin.end(JSON.stringify({program,start,steps,variables}));
  });
}

export function laboratory(data,persist) {
  const runs=data.runs??=[];
  return async ({action,id,project,program,start=0,steps=10,variables,expected,confidence})=>{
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
      if (program===undefined) {
        program=prior.program;
        variables??=prior.variables;
      }
    }
    if (!program || (action!=='validate' && (!project?.trim() || project.length>80 || expected===undefined || confidence===undefined)))
      throw Error('Supply project (1–80 characters), program, expected final value and confidence.');
    if (variables && JSON.stringify(variables).length>1024) throw Error('Use at most 16 short variable names.');
    const series=await simulate(program,start,steps,variables);
    if (action==='validate') return {valid:true,program};
    const actual=series.at(-1);
    const matched=Math.abs(expected-actual)<=1e-9*Math.max(1,Math.abs(actual));
    const run={...(id && {basedOn:id}),id:(runs.at(-1)?.id??0)+1,project,program,variables,start,steps,expected,confidence,
      actual,matched,series};
    runs.push(run);
    if (runs.length>32) runs.shift();
    persist();
    return run;
  };
}

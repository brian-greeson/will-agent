import app from '../package.json' with {type:'json'};
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {cpus,totalmem} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';

const mib=bytes=>Math.round(bytes/1048576);

function gpu() {
  const dir=readdirSync('/sys/class/drm').filter(name=>/^card\d+$/.test(name))
    .map(name=>'/sys/class/drm/'+name+'/device/').find(path=>existsSync(path+'gpu_busy_percent'));
  if (!dir) return null;
  const read=name=>Number(readFileSync(dir+name,'utf8'));
  return {busyPercent:read('gpu_busy_percent'),vramUsedMiB:mib(read('mem_info_vram_used')),
    vramTotalMiB:mib(read('mem_info_vram_total'))};
}

async function hardware() {
  const start=cpus();
  await sleep(100);
  const end=cpus();
  const elapsed=key=>end.reduce((sum,c,i)=>sum+c.times[key]-start[i].times[key],0);
  const total=Object.keys(start[0].times).map(elapsed).reduce((a,b)=>a+b,0);
  const available=readFileSync('/proc/meminfo','utf8').match(/MemAvailable:\s+(\d+)/)[1];
  return {cpu:start[0].model,cpuBusyPercent:total?Math.round(100*(1-elapsed('idle')/total)):null,
    ramTotalMiB:mib(totalmem()),ramAvailableMiB:Math.round(available/1024),gpu:gpu()};
}

export async function inspectRuntime(model,tools) {
  async function read(path) {
    const url=new URL(path,model.baseUrl);
    if (url.hostname!=='127.0.0.1') return;
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(2000)});
    if (response.ok) return response.json();
  }
  const [props,slots,host]=await Promise.all([
    read('/props').catch(()=>null),read('/slots').catch(()=>null),hardware().catch(()=>null)
  ]);
  const slot=slots?.[0];
  const {temperature,top_k,top_p,min_p,repeat_penalty,max_tokens}=slot?.params??{};
  return {
    versions:{app:app.version,node:process.version,llamaCpp:props?.build_info},
    model:model.id,file:props?.model_path,quantization:props?.model_ftype,
    context:{capacity:slot?.n_ctx??model.contextWindow,slotTokens:slot?.n_prompt_tokens??null},
    lastRequest:{temperature,top_k,top_p,min_p,repeat_penalty,max_tokens},
    tools:tools.map(tool=>tool.name),hardware:host
  };
}

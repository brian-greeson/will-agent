import {readFileSync} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import {extname} from 'node:path';
import {homedir} from 'node:os';

const baseUrl = 'http://127.0.0.1:18085/v1';

export function contextSize(value = '32768') {
  const size = Number(value);
  if (!/^\d+$/.test(value) || size < 8192 || size > 262144 || size % 256)
    throw Error('WILL_CONTEXT_SIZE must be a multiple of 256 from 8192 to 262144.');
  return size;
}

export const model = {
  id: 'gemma4-12b-abliterated',
  baseUrl,
  contextWindow: contextSize(process.env.WILL_CONTEXT_SIZE),
  get maxTokens() {
    const file=process.env.WILL_OUTPUT_LIMIT_FILE;
    if (file) {
      try {
        const limit=Number(readFileSync(file,'utf8'));
        if (Number.isSafeInteger(limit) && limit>0 && limit<this.contextWindow) return limit;
      } catch { /* Use the startup default until a setting is available. */ }
    }
    return 4096;
  }
};

export async function infer(messages,tools,signal) {
  const limit=model.maxTokens;
  const body=JSON.stringify({
    model:model.id,messages,max_tokens:limit,stream:false,
    tools:tools.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}))
  });
  let response,result;
  try {
    // Allow longer requests when the operator increases the generation budget.
    const timeout=AbortSignal.timeout(Math.max(600_000,limit*150));
    response=await fetch(baseUrl+'/chat/completions',{
      method:'POST',signal:signal?AbortSignal.any([signal,timeout]):timeout,redirect:'error',
      headers:{'Content-Type':'application/json'},body
    });
    result=await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error.name==='TimeoutError' || error instanceof TypeError ||
        response?.status===429 || response?.status>=500)
      throw Object.assign(Error('Inference unavailable.',{cause:error}),{transient:true});
    throw error;
  }
  if (!response.ok) {
    const error=Error('llama.cpp request failed (HTTP '+response.status+').');
    if (result.error?.type==='exceed_context_size_error' || /exceed.*context|context.*exceed/i.test(result.error?.message))
      error.code='context_overflow';
    else error.transient=[408,429,500,502,503,504].includes(response.status);
    throw error;
  }
  const choice=result.choices?.[0];
  if (choice?.message?.role!=='assistant') throw Error('Invalid llama.cpp response.');
  return {message:choice.message,finish_reason:choice.finish_reason,usage:result.usage,limit};
}

export async function parseInput(line){
 const match=line.match(/^\/(image|audio)\s+(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+([\s\S]*))?$/);
 if(!match){
  if(/^\/(image|audio)\b/.test(line)) throw Error('Use /image "path" question or /audio "path" question');
  return line;
 }
 const [,kind,a,b,c,prompt]=match;
 const path=(a||b||c).replace(/^~\//,homedir()+'/');
 const ext=extname(path).slice(1).toLowerCase();
 const ok=kind==='image'?['jpg','jpeg','png']:['wav','mp3','flac'];
 if(!ok.includes(ext)) throw Error('Supported: '+ok.join(', '));
 const info=await stat(path);
 if(!info.isFile()||info.size>24*1024*1024) throw Error('Choose a file up to 24 MiB.');
 const data=await readFile(path,'base64');
 const media=kind==='image'
   ? {type:'image_url',image_url:{url:'data:image/'+(ext==='jpg'?'jpeg':ext)+';base64,'+data}}
   : {type:'input_audio',input_audio:{data,format:ext}};
 return [media,{type:'text',text:prompt||(kind==='image'?'Describe this image.':'Transcribe this audio.')}];
}

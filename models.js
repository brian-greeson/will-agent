import {readFile,stat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {extname} from 'node:path';
import {homedir} from 'node:os';
import {createModels,createProvider} from '@earendil-works/pi-ai';
import {openAICompletionsApi} from '@earendil-works/pi-ai/api/openai-completions.lazy';

const baseUrl = 'http://127.0.0.1:18085/v1';

export function contextSize(value = '32768') {
  const size = Number(value);
  // llama.cpp pads the context to a multiple of 256. Keep Pi's budget identical.
  if (!/^\d+$/.test(value) || size < 8192 || size > 262144 || size % 256)
    throw Error('WILL_CONTEXT_SIZE must be a multiple of 256 from 8192 to 262144.');
  return size;
}

export function compactionFor({contextWindow = model.contextWindow, maxTokens = model.maxTokens}) {
  return {
    reserveTokens: Math.max(maxTokens, Math.min(4096, contextWindow / 4)),
    keepRecentTokens: Math.min(8192, contextWindow / 4),
    backgroundTokens: Math.min(2048, contextWindow / 16)
  };
}

export const model = {
  id: 'gemma4-12b-abliterated',
  name: 'Gemma 4 12B Abliterated',
  provider: 'local-gemma',
  api: 'openai-completions',
  baseUrl,
  reasoning: false,
  input: ['text', 'image'],
  contextWindow: contextSize(process.env.WILL_CONTEXT_SIZE),
  maxTokens: 2048,
  cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}
};

export const models = createModels();
const api = openAICompletionsApi();
let audio;
// Pi 1.12 has no audio part. Keep the clip in memory for this submission
// and replace only our own attachment marker in llama-server's request.
function attach(payload) {
 if (!audio) return payload;
 for(const m of payload.messages) {
  if(m.role!=='user') continue;
  const parts=typeof m.content==='string'?[{type:'text',text:m.content}]:m.content;
  if (!Array.isArray(parts)) continue;
  const index=parts.findIndex(p=>p.type==='text' && p.text.includes(audio.marker));
  if(index<0) continue;
  const text=parts[index].text.replace(audio.marker,'').trim();
  parts.splice(index,1,{type:'input_audio',input_audio:audio.clip},{type:'text',text});
  m.content=parts;
  return payload;
 }
 throw Error('Audio marker missing. Request cancelled.');
}
for(const name of ['stream','streamSimple']){
 const call=api[name];
 api[name]=(m,c,o)=>call(m,c,{...o,onPayload:async(p,model)=>attach((await o?.onPayload?.(p,model))??p)});
}
models.setProvider(createProvider({id:model.provider,name:'Local Gemma',baseUrl,models:[model],api,
 auth:{apiKey:{name:'Local',resolve:async()=>({auth:{apiKey:'local'}})}}}));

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
 if(kind==='image') return [{type:'image',mimeType:'image/'+(ext==='jpg'?'jpeg':ext),data},
  {type:'text',text:prompt||'Describe this image.'}];
 audio={marker:'[Audio clip for this turn '+randomUUID()+']',clip:{data,format:ext}};
 return audio.marker+'\n'+(prompt||'Transcribe this audio.');
}

export function clearAttachments() { audio = undefined; }

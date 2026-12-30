import {readFileSync} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import http from 'node:http';
import {extname} from 'node:path';
import {homedir} from 'node:os';

const baseUrl = 'http://127.0.0.1:18085/v1';

export function contextSize(value = '32768') {
  const size = Number(value);
  if (!/^\d+$/.test(value) || size < 8192 || size > 262144 || size % 256)
    throw Error('WILL_CONTEXT_SIZE must be a multiple of 256 from 8192 to 262144.');
  return size;
}

function setting(path) {
  try { return readFileSync(path,'utf8').trim(); } catch { return undefined; }
}

export const model = {
  id: 'gemma4-12b-abliterated',
  baseUrl,
  contextWindow: contextSize(process.env.WILL_CONTEXT_SIZE ?? (process.env.WILL_OUTPUT_LIMIT_FILE && setting(process.env.WILL_OUTPUT_LIMIT_FILE+'.context'))),
  get maxTokens() {
    const limit=Number(setting(process.env.WILL_OUTPUT_LIMIT_FILE));
    if (Number.isSafeInteger(limit) && limit>0 && limit<this.contextWindow) return limit;
    // With --no-context-shift llama.cpp stops at the actual remaining slot
    // capacity, including the rendered tools, media and any continuation.
    return this.contextWindow-1;
  }
};

// Check a bounded suffix for adjacent identical runs, including short loops.
export function repeating(text,copies) {
  if (!copies || text.length<192) return false;
  for (let n=1;n<=Math.min(512,Math.floor(text.length/copies));n++) {
    const length=n*Math.max(copies,Math.ceil(192/n));
    if (length<=text.length && text.slice(-length,-n)===text.slice(-length+n)) return true;
  }
  return false;
}

// Catch reasoning that repeatedly edits the same passage. Compare consecutive
// blocks against the newest one, counting occurrences so a short refrain alone
// cannot dominate an otherwise varied block.
export function revising(text,copies) {
  const size=96;
  if (!copies || text.length<size*copies*2) return false;
  const words=text.slice(-size*copies*16).toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
  if (words.length<size*copies) return false;
  function phrases(end) {
    const counts=new Map();
    for (let i=end-size;i<=end-5;i++) {
      const phrase=words.slice(i,i+5).join(' ');
      counts.set(phrase,(counts.get(phrase)??0)+1);
    }
    return counts;
  }
  const latest=phrases(words.length);
  for (let block=1;block<copies;block++) {
    let matches=0;
    for (const [phrase,count] of phrases(words.length-size*block))
      matches+=Math.min(count,latest.get(phrase)??0);
    if (matches<0.65*(size-4)) return false;
  }
  return true;
}

// A decision can recur even when the surrounding wording keeps changing.
// Require both self-corrections and repeated targets in a short stretch of
// reasoning. Keep distinct URLs separate, even when they share a domain.
export function circling(text,copies) {
  if (!copies) return false;
  const recent=text.slice(-copies*1200).replace(/’/g,"'")
    .split(/(?<=[.!?])\s+|\n+/).filter(Boolean).slice(-copies*3);
  let corrections=0, decisions=0, repeats=0;
  const targets=new Set();
  for (const sentence of recent) {
    if (/^\s*(?:wait|actually|on second thought|then again|no|maybe instead)\b/i.test(sentence)) corrections++;
    const choice=sentence.match(/\b(?:i'll|i will|i'm going to|let's|i should)\s+(?:just\s+)?(?:go with|choose|pick|select|use|read|try|open|call|start with|stick with)\s+(.+)/i);
    if (!choice) continue;
    const url=choice[1].match(/https?:\/\/[^\s`<>()\[\]]+/i);
    const target=url?.[0].replace(/[.!?,;]+$/, '') ?? choice[1].toLowerCase().replace(/^(?:the|a|an)\s+/,'')
      .split(/[,;.!?]|\s+(?:because|since|as|instead|first|for|to)\b/)[0]
      .replace(/[`"']/g,'').trim();
    if (!target) continue;
    decisions++;
    if (targets.has(target)) repeats++;
    targets.add(target);
  }
  return corrections>=copies && decisions>=copies+2 && repeats>=copies;
}

// llama.cpp requires the content field even when only reasoning was streamed.
// Normalize older working history as well as newly generated messages.
export function normalizeMessage(message) {
  if (message.role!=='assistant' || message.tool_calls?.length) return message;
  if (message.content!=null && !message.tool_calls) return message;
  const {tool_calls,...rest}=message;
  return {...rest,content:message.content??''};
}

export function inferenceError(status,body,limit) {
  const detail=body?.error??body;
  const type=typeof detail?.type==='string'?detail.type.replace(/[^\w.-]/g,'').slice(0,80):'';
  const raw=typeof detail==='string'?detail:detail?.message;
  // Keep the diagnostic line, never dump the request, template trace or full body.
  const reason=typeof raw==='string'?raw.trim().split(/[\r\n]/,1)[0]
    .replace(/[\x00-\x1f\x7f]/g,' ').replace(/data:[^\s]+/gi,'[media]').slice(0,500):'';
  const error=Error(`llama.cpp HTTP ${status}${type?' '+type:''}: ${reason||'No error detail returned.'}`);
  Object.assign(error,{status,limit,type,transient:[408,429,500,502,503,504].includes(status)});
  if (type==='exceed_context_size_error' || /exceed.*context|context.*exceed/i.test(raw))
    error.code='context_overflow';
  else if (status===400 || status===422) error.code='invalid_request';
  return error;
}

async function readStream(response,preview,copies,limit) {
  let checked=0;
  const message={role:'assistant'};
  let pending='',finish_reason,usage;
  for await (const chunk of response) {
    const lines=(pending+chunk).split('\n');
    pending=lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data=line.slice(5).trim();
      if (data==='[DONE]') {
        if (!finish_reason) throw Error('Missing completion.');
        return {choices:[{message,finish_reason}],usage};
      }
      const event=JSON.parse(data);
      if (event.error) throw inferenceError(event.error.code||500,event,limit);
      usage=event.usage??usage;
      const choice=event.choices?.[0], delta=choice?.delta??{};
      finish_reason=choice?.finish_reason??finish_reason;
      for (const key of ['content','reasoning_content']) {
        if (delta[key]) message[key]=(message[key]??'')+delta[key];
      }
      for (const part of delta.tool_calls??[]) {
        message.tool_calls??=[];
        const call=message.tool_calls[part.index]??={type:'function',function:{name:'',arguments:''}};
        if (part.id) call.id=part.id;
        call.function.name+=part.function?.name??'';
        call.function.arguments+=part.function?.arguments??'';
      }
      preview?.(delta.content,event.timings,delta.reasoning_content);
      if (copies && ++checked%32===0 && !message.tool_calls &&
          (repeating(message.content || message.reasoning_content || '',copies) ||
           (!message.content && (circling(message.reasoning_content??'',copies) ||
                                 revising(message.reasoning_content??'',copies))))) {
        const t=event.timings;
        const usage=t && {completion_tokens:t.predicted_n,total_tokens:t.prompt_n+t.cache_n+t.predicted_n};
        return {choices:[{message,finish_reason:'repetition'}],usage};
      }
    }
  }
  throw Error('Incomplete generation stream.');
}

export async function infer(messages,tools,signal,preview,{checkpoint=false,copies=0}={}) {
  const limit=checkpoint ? 384 : model.maxTokens;
  const stream=!!(preview || copies);
  const last=messages.at(-1);
  const body=JSON.stringify({
    model:model.id,messages:messages.map(normalizeMessage),max_tokens:limit,stream,
    ...(checkpoint && {chat_template_kwargs:{enable_thinking:false}}),
    ...(stream && {stream_options:{include_usage:true},timings_per_token:true}),
    ...(last?.role==='assistant' && {
      add_generation_prompt:false,continue_final_message:last.content?'content':'reasoning_content'
    }),
    tools:tools.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}))
  });
  let response,result;
  try {
    // A non-streaming generation can exceed fetch's five-minute headers timeout.
    const timeout=AbortSignal.timeout(Math.max(600_000,limit*150));
    response=await new Promise((resolve,reject)=>{
      http.request(baseUrl+'/chat/completions',{
        method:'POST',signal:signal?AbortSignal.any([signal,timeout]):timeout,
        headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}
      },resolve).on('error',reject).end(body);
    });
    response.setEncoding('utf8');
    if (response.statusCode===200 && stream && response.headers['content-type']?.includes('text/event-stream'))
      result=await readStream(response,preview,copies,limit);
    else {
      let json='';
      for await (const chunk of response) json+=chunk;
      try { result=JSON.parse(json); }
      catch (error) {
        if (response.statusCode===200) throw error;
        result=json;
      }
    }
  } catch (error) {
    if (signal?.aborted || error.status) throw error;
    if (!(error instanceof SyntaxError) || [408,429].includes(response?.statusCode) || response?.statusCode>=500)
      throw Object.assign(Error('Inference unavailable.',{cause:error}),{transient:true});
    throw error;
  }
  if (response.statusCode!==200) throw inferenceError(response.statusCode,result,limit);
  const choice=result.choices?.[0];
  if (preview && response.headers['content-type']?.includes('application/json'))
    preview(choice?.message?.content,result.timings,choice?.message?.reasoning_content);
  if (choice?.message?.role!=='assistant') throw Error('Invalid llama.cpp response.');
  return {message:normalizeMessage(choice.message),finish_reason:choice.finish_reason,usage:result.usage,limit};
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

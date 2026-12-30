// Static word embeddings from Will's local GGUF. Read just the metadata and
// selected Q6_K rows. No second inference server or GPU allocation.
import {openSync,readSync,closeSync} from 'node:fs';

const model='/models/gemma4-12b-abliterated/Gemma-4-12B-it-Abliterated-Q4_K_M.gguf';
const width=384;

function index(fd) {
  const bytes=Buffer.alloc(16*1024*1024);
  const view=new DataView(bytes.buffer,0,readSync(fd,bytes,0,bytes.length,0));
  let at=0;
  const u32=()=>view.getUint32((at+=4)-4,true);
  const size=()=>Number(view.getBigUint64((at+=8)-8,true));
  function string() {
    const n=size();
    if (at+n>view.byteLength) throw Error('GGUF metadata exceeds buffer');
    const start=at;
    at+=n;
    return bytes.toString('utf8',start,at);
  }
  if (u32()!==0x46554747 || u32()!==3) throw Error('Expected GGUF v3');
  const tensors=size(),fields=size(),ids=new Map();
  let alignment=32,row;
  function skip(type,key) {
    if (type===8) { string(); return; }
    if (type===9) {
      const kind=u32(),count=size();
      if (count>1e6 || kind===9) throw Error('Unsupported GGUF array');
      for (let i=0;i<count;i++) {
        if (key==='tokenizer.ggml.tokens' && kind===8) {
          const token=string();
          if (/^▁?\p{L}{3,}$/u.test(token)) ids.set(token,i);
        } else skip(kind);
      }
      return;
    }
    const n=[1,1,2,2,4,4,4,1,0,0,8,8,8][type];
    if (!n) throw Error('Unknown GGUF field');
    at+=n;
  }
  for (let i=0;i<fields;i++) {
    const key=string(),type=u32();
    if (key==='general.alignment' && type===4) alignment=u32();
    else skip(type,key);
  }
  for (let i=0;i<tensors;i++) {
    const name=string(),dims=u32();
    if (dims>4) throw Error('Unsupported GGUF dimensions');
    const shape=Array.from({length:dims},size);
    const type=u32(),offset=size();
    if (name==='token_embd.weight' && type===14 && shape[0]===3840) row=offset;
  }
  if (!ids.size || row===undefined) throw Error('Expected Gemma Q6_K token embeddings');
  return {ids,start:Math.ceil(at/alignment)*alignment+row};
}

// A Q6_K block contains 256 signed 6-bit values, 16 int8 scales and one
// fp16 multiplier. Fold the 3840 coordinates into a compact similarity sketch.
function decode(bytes) {
  const out=new Float32Array(width);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  for (let block=0;block<15;block++) {
    const base=block*210,d=view.getFloat16(base+208,true);
    for (let i=0;i<256;i++) {
      const half=i>>7,part=(i>>5)&3,lane=i&31;
      const low=bytes[base+half*64+(i&63)] >> (part>=2?4:0);
      const high=bytes[base+128+half*32+lane] >> (part*2);
      const q=((low&15)|((high&3)<<4))-32;
      out[(block*256+i)%width]+=q*d*bytes.readInt8(base+192+(i>>4));
    }
  }
  const norm=Math.hypot(...out)||1;
  return out.map(x=>x/norm);
}

export function openEncoder(path=model) {
  const fd=openSync(path,'r');
  try {
    const {ids,start}=index(fd),cache=new Map(),bytes=Buffer.alloc(15*210);
    return {close:()=>closeSync(fd),encode(words) {
      const sum=new Float32Array(width);
      let hits=0;
      for (const word of words) {
        const id=ids.get('▁'+word)??ids.get(word);
        if (id===undefined) continue;
        if (!cache.has(id)) {
          if (readSync(fd,bytes,0,bytes.length,start+id*bytes.length)!==bytes.length)
            throw Error('Incomplete embedding row');
          if (cache.size>=2048) cache.delete(cache.keys().next().value);
          cache.set(id,decode(bytes));
        }
        const vec=cache.get(id);
        for (let i=0;i<width;i++) sum[i]+=vec[i];
        hits++;
      }
      if (!hits) return;
      const scale=120/Math.max(...sum.map(Math.abs),1e-9);
      return Buffer.from(Int8Array.from(sum,x=>Math.round(x*scale))).toString('base64');
    }};
  } catch (error) { closeSync(fd); throw error; }
}

export function cosine(a,b) {
  if (!a || !b) return 0;
  const x=new Int8Array(Buffer.from(a,'base64')),y=new Int8Array(Buffer.from(b,'base64'));
  let dot=0,left=0,right=0;
  for (let i=0;i<x.length;i++) {
    dot+=x[i]*y[i];
    left+=x[i]*x[i];
    right+=y[i]*y[i];
  }
  return dot/Math.sqrt(left*right)||0;
}

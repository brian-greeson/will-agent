import {hash} from 'node:crypto';
import {globSync,readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';

// Node caches ES modules by URL. Give an entire revision one cache key,
// including relative imports, and reuse the same modules on a no-op reload.
export async function loadRevision(model) {
  const files=globSync(['cognition.js','inference.js','tools.js','tools/**/*.js'],{cwd:import.meta.dirname});
  const sources=new Map();
  for (const file of files.sort()) {
    const url=new URL(file,import.meta.url);
    sources.set(url.href,readFileSync(url,'utf8'));
  }
  const version='?will='+hash('sha256',JSON.stringify([...sources]));
  const hooks=registerHooks({
    resolve(name,ctx,next) {
      if (ctx.parentURL?.endsWith(version) && name.startsWith('.') && name.endsWith('.js'))
        name+=version;
      return next(name,ctx);
    },
    load(url,ctx,next) {
      if (!url.endsWith(version)) return next(url,ctx);
      const source=sources.get(url.slice(0,-version.length));
      if (source===undefined) throw Error('Module outside reload scope: '+url);
      return {format:'module',source,shortCircuit:true};
    }
  });
  try {
    const {think}=await import('./cognition.js'+version);
    const {model:next,infer,parseInput}=await import('./inference.js'+version);
    const {createTools}=await import('./tools.js'+version);
    if (![think,infer,parseInput,createTools].every(fn=>typeof fn==='function'))
      throw Error('Missing runtime exports.');
    if (next.id!==model.id || next.baseUrl!==model.baseUrl || next.contextWindow!==model.contextWindow)
      throw Error('Model changes require a restart.');
    return {think,model:next,infer,parseInput,createTools};
  } finally { hooks.deregister(); }
}

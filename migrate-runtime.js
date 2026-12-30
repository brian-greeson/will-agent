// Run once with Will stopped. Never open the agent database or start cognition.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, lstatSync, mkdirSync, readlinkSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundledRuntime, runtimeDirectory, runtimeRoot, withServer } from './server.js';
import { infer, model } from './inference.js';

const build='b13793';
const exists=path=>lstatSync(path,{throwIfNoEntry:false});
function compare(source,destination) {
  execFileSync('diff',['-qr','--no-dereference',source,destination],{stdio:'inherit'});
}

export async function migrate(source,root,verify) {
  const version=join(root,build),current=join(root,'current');
  if (!lstatSync(source).isDirectory() || realpathSync(source)!==source)
    throw Error('Expected the original runtime directory.');
  mkdirSync(root,{recursive:true,mode:0o700});
  if (realpathSync(root).startsWith(source+'/') || realpathSync(root)===source)
    throw Error('Destination must be outside the source.');
  if (exists(current) && (!exists(current).isSymbolicLink() || readlinkSync(current)!==build))
    throw Error('Another current version is configured. Leaving both installations alone.');
  if (!exists(version))
    cpSync(source,version,{recursive:true,verbatimSymlinks:true,force:false,errorOnExist:true});
  if (!lstatSync(version).isDirectory() || realpathSync(version)===source)
    throw Error('Expected an independent runtime copy.');
  compare(source,version);
  const candidate=runtimeDirectory(version);
  // Keep current unpublished until the real server passes every check.
  if (await verify(candidate)!==true) throw Error('Verification did not complete.');
  if (!exists(current)) symlinkSync(build,current);
  if (runtimeDirectory('',root,source)!==candidate || realpathSync(version)!==candidate)
    throw Error('Default runtime did not resolve to the verified installation.');
  compare(source,version);
  rmSync(source,{recursive:true});
  console.log('Verified runtime installed at',candidate);
}

async function smokeTest(candidate) {
  const env={...process.env,LD_LIBRARY_PATH:candidate};
  const result=spawnSync(join(candidate,'llama-server'),['--version'],{env,encoding:'utf8'});
  const version=result.stdout+result.stderr;
  if (result.status!==0 || !version.includes('build '+build.slice(1)+','))
    throw Error('Unexpected llama.cpp build. '+version);
  console.log(version.trim());
  process.env.LLAMA_CPP_HOME=candidate;
  let verified=false;
  await withServer(model,async signal=>{
    const {message}=await infer([{role:'user',content:'What is 17 + 25? Reply with only the number.'}],
      [],AbortSignal.any([signal,AbortSignal.timeout(90000)]),undefined,{checkpoint:true});
    if (message.content?.trim()!=='42') throw Error('Unexpected inference response.');
    verified=true;
    console.log('Gemma inference passed.');
  });
  return verified && !process.exitCode;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.env.LLAMA_CPP_HOME) throw Error('Unset LLAMA_CPP_HOME before migrating the default runtime.');
  await migrate(bundledRuntime,runtimeRoot,smokeTest);
}

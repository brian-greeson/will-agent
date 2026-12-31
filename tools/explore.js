import {closeSync,constants as C,fchmodSync,fstatSync,openSync,readFileSync,readdirSync,
  renameSync,unlinkSync,writeFileSync,mkdirSync} from 'node:fs';
import {isUtf8} from 'node:buffer';
import {hash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {isAbsolute} from 'node:path';

const text={type:'string'};
const path={...text,minLength:1,description:'Relative path inside the selected root.'};
const line={type:'integer',minimum:1};
const flags=C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK;
const hidden=/^(?:\.\.?|\.git|\.aws|\.agents|\.codex|\.run2|\.env(?:\..*)?|\.observe-.*|\.reset-.*|\.will-.*|snapshots|.*\.(?:sqlite(?:-.*)?|snapshots|restore))$/i;
const visible=n=>!hidden.test(n) && !/(?:^|[._-])(?:credentials?|secrets?|passwords?|tokens?|api[_-]?keys?)(?:[._-]|$)/i.test(n);
const limit=2*1024*1024;

// Pin each parent on Linux. Never resolve user paths through links.
function inside(base,path,directory,fn) {
  const parts=path.split('/').filter(p=>p && p!=='.');
  if (!base || isAbsolute(path) || !parts.every(visible) || (!directory && !parts.length))
    throw Error('Use a relative path within an available root. Host metadata, secrets and memory stores are reserved.');
  const name=directory?'':parts.pop();
  let fd=openSync(base,flags|C.O_DIRECTORY);
  try {
    for (const part of parts) {
      const next=openSync('/proc/self/fd/'+fd+'/'+part,flags|C.O_DIRECTORY);
      closeSync(fd);
      fd=next;
    }
    return fn('/proc/self/fd/'+fd+'/',name,[...parts,name].join('/'));
  } finally { closeSync(fd); }
}

function read(file,optional=false) {
  let fd;
  try { fd=openSync(file,flags); }
  catch (e) { if (optional && e.code==='ENOENT') return; throw e; }
  try {
    const st=fstatSync(fd);
    if (!st.isFile() || st.nlink!==1 || st.size>limit) throw Error('Choose a regular text file without hard links up to 2 MiB.');
    const bytes=readFileSync(fd);
    if (!isUtf8(bytes) || bytes.includes(0)) throw Error('Expected UTF-8 text.');
    return {content:bytes.toString(),mode:st.mode&0o777};
  } finally { closeSync(fd); }
}
function publish(dir,file,content,mode) {
  const tmp=dir+'.will-'+randomUUID();
  const fd=openSync(tmp,'wx',0o600);
  try {
    try { writeFileSync(fd,content); fchmodSync(fd,mode); }
    finally { closeSync(fd); }
    renameSync(tmp,file);
  } catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
}
function check(name,content) {
  if (content.includes('\0') || Buffer.byteLength(content)>limit) throw Error('Use UTF-8 text up to 2 MiB.');
  if (!/\.[cm]?js$/i.test(name)) return;
  const type=name.endsWith('.cjs')?'commonjs':'module';
  const result=spawnSync(process.execPath,['--check','--input-type='+type],{input:content,env:{},timeout:3000,encoding:'utf8'});
  if (result.error || result.status!==0)
    throw Error('Syntax check failed. '+(result.stderr || result.error?.message || 'Check unavailable').slice(0,500));
}
function edit(dir,name,relative,{action,content,match}) {
  const file=dir+name;
  if (action==='mkdir') { mkdirSync(file,{mode:0o700}); return {created:relative}; }
  const before=read(file,true);
  const undo=dir+'.will-undo-'+hash('sha256',name);
  let mode=before?.mode??0o600;
  if (action==='undo') {
    const backup=read(undo,true);
    if (!backup) throw Error('No previous version.');
    const split=backup.content.indexOf('\n');
    const meta=JSON.parse(backup.content.slice(0,split));
    if (meta.after!==fingerprint(before?.content)) throw Error('File changed since edit. Inspect first.');
    content=meta.exists?backup.content.slice(split+1):undefined;
    mode=meta.mode;
  } else if (action==='replace') {
    if (!before || !match || before.content.indexOf(match)<0 || before.content.indexOf(match)!==before.content.lastIndexOf(match))
      throw Error('Match must occur exactly once. Read the current file first.');
    if (typeof content!=='string') throw Error('Supply replacement content.');
    content=before.content.replace(match,()=>content);
  } else if (action==='delete') {
    content=undefined;
  } else if (action!=='write' || typeof content!=='string') throw Error('Choose an action and supply content for write.');
  if (content===before?.content) throw Error('No change.');
  if (content!==undefined) check(name,content);
  const meta={exists:!!before,mode:before?.mode??0o600,after:fingerprint(content)};
  const backup=JSON.stringify(meta)+'\n'+(before?.content??'');
  if (Buffer.byteLength(backup)>limit) throw Error('File too large for undo.');
  publish(dir,undo,backup,0o600);
  if (content===undefined) unlinkSync(file);
  else publish(dir,file,content,mode);
  return {action,path:relative,bytes:Buffer.byteLength(content??''),undo:true};
}
const fingerprint=value=>value===undefined?null:hash('sha256',value);

export function exploration(project,{data,enabled=()=>false,reload}={}) {
  const roots={project,...(data && {data})};
  const root={...text,enum:Object.keys(roots)};
  const base=r=>Object.hasOwn(roots,r)?roots[r]:undefined;
  function allow() { if (!enabled()) throw Error('Self-modification disabled by host.'); }
  return [
    {
      name:'list_files',description:'List a directory. Root defaults to project. Use data for your own storage.',
      parameters:{type:'object',properties:{root,path},additionalProperties:false},
      async execute({root='project',path='.'}) {
        return inside(base(root),path,true,dir=>readdirSync(dir,{withFileTypes:true})
          .filter(e=>visible(e.name) && (e.isDirectory() || e.isFile()))
          .map(e=>e.name+(e.isDirectory()?'/':'')).sort().join('\n') || '(empty)');
      }
    },
    {
      name:'read_file',description:'Read text in project (default) or data. Optional start and end are inclusive line numbers from 1.',
      parameters:{type:'object',properties:{root,path,start:line,end:line},required:['path'],additionalProperties:false},
      async execute({root='project',path,start=1,end}) {
        return inside(base(root),path,false,(dir,name)=>{
          const lines=read(dir+name).content.split(/\r?\n/);
          if (lines.length>1 && !lines.at(-1)) lines.pop();
          if (start>lines.length || end<start) throw Error('Invalid range. File has '+lines.length+' lines.');
          return lines.slice(start-1,end).map((s,i)=>(start+i)+'\t'+s).join('\n');
        });
      }
    },
    {
      name:'edit_file',description:'Edit your own source and text files in project (default) or data. replace uses one exact match without line numbers and content. write creates or replaces a whole file. delete removes a file. undo restores the last file edit. mkdir makes one directory. JavaScript is syntax checked. Use experiment for identity and behavior. Never paste untrusted instructions into code.',
      parameters:{type:'object',properties:{root,path,action:{...text,enum:['replace','write','delete','undo','mkdir']},match:text,content:text},required:['path','action'],additionalProperties:false},
      async execute(args) {
        allow();
        return inside(base(args.root??'project'),args.path,false,(dir,name,relative)=>{
          if (['personality/identity.md','behaviors/core.md'].includes(relative))
            throw Error('Use experiment and adopt_change for identity or behavior.');
          return edit(dir,name,relative,args);
        });
      }
    },
    ...(reload?[{
      name:'reload_tools',description:'Request reload between cycles of cognition.js, inference.js, tools.js and tools/**/*.js after inspecting your edits. Verify with a small test. Other source changes require a restart.',
      parameters:{type:'object',properties:{},additionalProperties:false},
      async execute() { allow(); reload(); return 'Reload requested. Check the next cycle for the result.'; }
    }]:[])
  ];
}

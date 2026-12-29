import {closeSync, constants, fstatSync, openSync, readFileSync, readdirSync} from 'node:fs';
import {isUtf8} from 'node:buffer';
import {isAbsolute} from 'node:path';

const code=/\.[cm]?[jt]sx?$/i;
const source=/\.(?:md|txt|json|html|css|ya?ml)$/i;
const credentials=/(?:^|[._-])(?:credentials?|secrets?|private|passwords?|tokens?|api[_-]?keys?)(?:[._-]|$)|^auth\.json$/i;
const visible=name=>!/^\.|\.(?:restore|snapshots)$/i.test(name) && (code.test(name) || !credentials.test(name));
const readable=name=>code.test(name) || source.test(name);
const path={type:'string',minLength:1,description:'Path relative to the project root.'};
const start={type:'integer',minimum:1,description:'First line to read, counting from 1.'};
const end={type:'integer',minimum:1,description:'Last line to read, inclusive.'};

// Resolve each component through its open parent on Linux, never following project symlinks.
function inspect(root,path,directory,read) {
  const parts=path.split('/').filter(p=>p && p!=='.');
  if (isAbsolute(path) || !parts.every(visible) || (!directory && !readable(parts.at(-1))))
    throw Error('Choose a relative project source or documentation path.');
  const flags=constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let fd=openSync(root,flags | constants.O_DIRECTORY);
  try {
    for (const part of parts) {
      const next=openSync('/proc/self/fd/'+fd+'/'+part,flags);
      closeSync(fd);
      fd=next;
    }
    return read(fd);
  } finally { closeSync(fd); }
}

export function exploration(root) {
  return [
    {
      name:'list_files',description:'List a directory in your project. Omit path for the project root.',
      parameters:{type:'object',properties:{path},additionalProperties:false},
      async execute({path='.'}) {
        return inspect(root,path,true,fd=>{
          const entries=readdirSync('/proc/self/fd/'+fd,{withFileTypes:true});
          return entries.filter(e=>visible(e.name) && (e.isDirectory() || (e.isFile() && readable(e.name))))
            .map(e=>e.name+(e.isDirectory()?'/':'')).sort().join('\n') || '(empty)';
        });
      }
    },
    {
      name:'read_file',description:'Read project source or documentation by relative path. Optional start and end are inclusive line numbers from 1.',
      parameters:{type:'object',properties:{path,start,end},required:['path'],additionalProperties:false},
      async execute({path,start=1,end}) {
        return inspect(root,path,false,fd=>{
          const stat=fstatSync(fd);
          if (!stat.isFile() || stat.size>2*1024*1024) throw Error('Choose a text file up to 2 MiB.');
          const bytes=readFileSync(fd);
          if (!isUtf8(bytes) || bytes.includes(0)) throw Error('Expected UTF-8 text.');
          const lines=bytes.toString().split(/\r?\n/);
          if (lines.length>1 && !lines.at(-1)) lines.pop();
          if (start>lines.length || end<start) throw Error('Invalid range. File has '+lines.length+' lines.');
          return lines.slice(start-1,end).map((s,i)=>(start+i)+'\t'+s).join('\n');
        });
      }
    }
  ];
}

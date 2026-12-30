import {createServer} from 'node:net';
import {statSync} from 'node:fs';
import {join} from 'node:path';

// One read-only, RAM-only snapshot per process, shared across hot reloads.
// Bind it to this session's socket so a previous process cannot supply a preview.
const key=Symbol.for('will.liveGeneration');
export function generation() {
  const {XDG_RUNTIME_DIR:dir,WILL_OBSERVE_SOCKET:socket}=process.env;
  if (!dir || !socket) return;
  if (globalThis[key]) return globalThis[key];
  try {
    const st=statSync(dir);
    if (st.uid!==process.getuid() || (st.mode & 0o077)) return;
    const path=join(dir,'will-generation-'+statSync(socket).ino+'.sock');
    const live={};
    const server=createServer(peer=>{
      peer.on('error',()=>peer.destroy());
      peer.end(JSON.stringify(live.current??null));
    });
    server.on('error',()=>{ delete globalThis[key]; });
    server.once('listening',()=>process.once('exit',()=>server.close()));
    server.listen(path).unref();
    globalThis[key]=live;
    return live;
  } catch { /* Observation is optional. */ }
}

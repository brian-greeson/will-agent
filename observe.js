import {createServer} from 'node:net';
import {createInterface} from 'node:readline';

// A single local subscriber may disconnect without blocking cognition.
export function observe(socket,classifier=()=>undefined) {
  if (!socket) return;
  let client, opening=[], state, pending, sequence=0, reload='idle';
  function publishStatus() {
    publish({kind:'status',state,hotReload:true,reload,shadowMode:classifier()?.mode});
  }
  const server=createServer(connection=>{
    client?.destroy();
    client=connection;
    connection.on('error',()=>connection.destroy());
    connection.on('close',()=>{
      if (client===connection) client=undefined;
      if (pending?.peer===connection) pending.finish('unknown');
    });
    createInterface({input:connection}).on('error',()=>connection.destroy()).on('line',line=>{
      const change=/^shadow (off|shadow|advisory) (\d{1,12})$/.exec(line);
      if (change && client===connection) {
        const current=classifier();
        current?.setMode(change[1]);
        publish({kind:'shadow',id:change[2],shadowMode:current?.mode});
      }
      if (pending?.peer===connection && line==='ack '+pending.id) pending.finish('accepted');
    });
    if (state) publishStatus();
    if (opening) {
      for (const line of opening) connection.write(line);
      opening=null;
    }
  });
  server.on('error',error=>console.error('Observe connection unavailable:',error.code));
  server.listen(socket);
  function publish(event) {
    const line=JSON.stringify({...event,at:Date.now()})+'\n';
    if (!client?.writable) {
      if (event.kind==='thought' && opening && opening.length<4) opening.push(line);
      return false;
    }
    if (client.writableLength>262144) {
      client.destroy();
      return false;
    }
    client.write(line);
    return true;
  }
  // Tool calls run serially. Never replay a message with an uncertain outcome.
  async function message(text) {
    if (!text?.trim() || text.length>65536 || pending) return 'unavailable';
    const id=++sequence;
    if (!publish({kind:'message',id,text})) return 'unavailable';
    return new Promise(resolve=>{
      const timer=setTimeout(()=>finish('unknown'),2000);
      function finish(result) {
        clearTimeout(timer);
        pending=undefined;
        resolve(result);
      }
      pending={peer:client,id,finish};
    });
  }
  return {
    message,
    status(next){state=next;publishStatus()},
    reload(next){reload=next;publishStatus()},
    thought(text,position){if (text?.trim()) publish({kind:'thought',text:text.slice(0,65536),position})},
    close(){client?.destroy();server.close()}
  };
}

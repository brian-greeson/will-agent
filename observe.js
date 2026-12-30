import {createServer} from 'node:net';

// A single local subscriber may disconnect without blocking cognition.
export function observe(socket) {
  if (!socket) return;
  let client, opening=[];
  const server=createServer(connection=>{
    client?.destroy();
    client=connection;
    if (opening) {
      for (const line of opening) connection.write(line);
      opening=null;
    }
    connection.on('error',()=>connection.destroy());
    connection.on('close',()=>{if (client===connection) client=undefined});
  });
  server.on('error',error=>console.error('Observe connection unavailable:',error.code));
  server.listen(socket);
  function publish(kind,text,position) {
    if (!text?.trim()) return;
    const line=JSON.stringify({kind,text:text.slice(0,65536),position,at:Date.now()})+'\n';
    if (!client) {
      if (opening && opening.length<4) opening.push(line);
      return;
    }
    if (client.writableLength>262144) return client.destroy();
    client.write(line);
  }
  return {
    message:text=>publish('message',text),
    thought:(text,position)=>publish('thought',text,position),
    close(){client?.destroy();server.close()}
  };
}

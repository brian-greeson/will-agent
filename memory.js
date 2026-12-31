import {openDrives} from './drives.js';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {openGoals} from './goals.js';

function stateLimit() {
  const file=process.env.WILL_OUTPUT_LIMIT_FILE;
  if (file) {
    try {
      const n=Number(readFileSync(file+'.state','utf8'));
      if (Number.isInteger(n) && n>=256 && n<=8192) return n;
    } catch { /* The optional workstation setting may be absent. */ }
  }
  return 2048;
}

function capacity(used,maximum) {
  return {maximum,used,remaining:Math.max(0,maximum-used),overBy:Math.max(0,used-maximum)};
}

export const defaults = Object.freeze({
  step:1, decay:0.05, reinforcement:1, association:0.5, spreadCutoff:0.05, impact:1, spontaneous:3, fade:0.5,
  ignore:'a an the and but or if as at about by for from in of on to with i me my you your we our it its this that is are was were be been have has had do did does can would should could what when how where who why please remember recall tell'
});

function number(value,max=Number.MAX_SAFE_INTEGER) {
  if (!Number.isFinite(value) || value<0 || value>max) throw Error('Expected a number from 0 to '+max);
  return value;
}
function text(value) {
  if (typeof value!=='string' || !value.trim()) throw Error('Expected nonempty text.');
  if (value.trim().length>1000) throw Error('Use at most 1000 characters.');
  return value.trim();
}
function json(value,limit,label) {
  const encoded=JSON.stringify(value);
  if (encoded.length>limit) throw Error(label+' must fit within '+limit+' JSON characters.');
  return encoded;
}
function words(value) {
  return new Set(value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu));
}

// Never mix transcripts or unrelated tables into Will's database or snapshots.
export function checkSchema(db,allowEmpty=false) {
  const names=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")
    .all().map(row=>row.name).sort();
  if (allowEmpty && !names.length) return;
  if (!['will_associations,will_internal,will_memories',
        'will_associations,will_goal_events,will_goals,will_internal,will_memories'].includes(names.join(',')))
    throw Error('Expected a Will memory database.');
}

export function openMemory(path,phase) {
  const db=new DatabaseSync(path);
  let goals,drives;
  try {
    checkSchema(db,true);
    db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA secure_delete=ON;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS will_internal (
        id INTEGER PRIMARY KEY CHECK(id=1), position REAL, state TEXT, settings TEXT
      );
      INSERT OR IGNORE INTO will_internal(id,position,state,settings) VALUES(1,0,'{}','{}');
      CREATE TABLE IF NOT EXISTS will_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT, impact REAL, source TEXT,
        created REAL, last_recalled REAL, recall_count INTEGER DEFAULT 0, strength REAL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS will_associations (
        a INTEGER REFERENCES will_memories ON DELETE CASCADE,
        b INTEGER REFERENCES will_memories ON DELETE CASCADE,
        strength REAL, PRIMARY KEY(a,b), CHECK(a<b)
      );
    `);
    if (!db.prepare("PRAGMA table_info(will_internal)").all().some(c=>c.name==='revisions'))
      db.exec("ALTER TABLE will_internal ADD COLUMN revisions TEXT");
    goals=openGoals(db);
    drives=openDrives(db,phase);
  } catch (error) { db.close(); throw error; }

  function inspect() {
    const {position,state,settings}=db.prepare('SELECT position,state,settings FROM will_internal').get();
    return {position,state:JSON.parse(state),settings:{...defaults,...JSON.parse(settings)}};
  }
  function configure(patch) {
    const {settings}=inspect();
    for (const [key,value] of Object.entries(patch)) {
      if (!Object.hasOwn(defaults,key)) throw Error('Unknown setting: '+key);
      if (key==='ignore') {
        if (typeof value!=='string' || value.length>512) throw Error('Use up to 512 characters of words to ignore.');
        settings.ignore=value;
        continue;
      }
      if (key==='spontaneous' && (!Number.isInteger(value) || value>10))
        throw Error('Spontaneous recall count must be an integer from 0 to 10.');
      settings[key]=number(value,key==='fade'||key==='spreadCutoff'?1:1e6);
    }
    db.prepare('UPDATE will_internal SET settings=?').run(JSON.stringify(settings));
    return settings;
  }
  function experience(weight) {
    const current=inspect();
    const position=number(current.position+number(weight??current.settings.step,1e6));
    db.prepare('UPDATE will_internal SET position=?').run(position);
    return position;
  }
  function setState(key,value) {
    const {state}=inspect();
    const used=JSON.stringify(state).length;
    const maximum=stateLimit();
    // JSON omits undefined keys, so removing a variable leaves no tombstone.
    const encoded=JSON.stringify({...state,[text(key)]:value});
    if (encoded.length>maximum && encoded.length>=used)
      throw Error(`State unchanged. Using ${used}/${maximum} JSON characters. This edit would use ${encoded.length}. Shorten a value with set_state or remove an obsolete key with remove_state before retrying.`);
    db.prepare('UPDATE will_internal SET state=?').run(encoded);
    return {key,value,stateCapacity:capacity(encoded.length,maximum)};
  }

  const record=row=>({...row,source:JSON.parse(row.source)});
  function get(id) {
    const row=db.prepare('SELECT * FROM will_memories WHERE id=?').get(id);
    if (!row) throw Error('Unknown memory: '+id);
    const associations=db.prepare(`SELECT b AS id,strength FROM will_associations WHERE a=?
      UNION ALL SELECT a,strength FROM will_associations WHERE b=?`).all(id,id);
    return {...record(row),associations};
  }
  function remember(content,impact=0.5,source=null) {
    const result=db.prepare('INSERT INTO will_memories(content,impact,source,created) VALUES(?,?,?,?)')
      .run(text(content),number(impact,1),json(source,512,'Source'),inspect().position);
    return get(result.lastInsertRowid);
  }
  function revise(id,content,impact,strength,source) {
    const old=get(id);
    if (source!==undefined) old.source=source;
    db.prepare('UPDATE will_memories SET content=?,impact=?,strength=?,source=? WHERE id=?')
      .run(text(content??old.content),number(impact??old.impact,1),number(strength??old.strength),
        json(old.source,512,'Source'),id);
    return get(id);
  }
  function forget(id) {
    return {deleted:db.prepare('DELETE FROM will_memories WHERE id=?').run(id).changes};
  }
  function associate(a,b,strength=1) {
    if (a===b) throw Error('Choose two different memories.');
    if (a>b) [a,b]=[b,a];
    if (number(strength,1)===0) db.prepare('DELETE FROM will_associations WHERE a=? AND b=?').run(a,b);
    else db.prepare('INSERT OR REPLACE INTO will_associations VALUES(?,?,?)').run(a,b,strength);
    return {a,b,strength};
  }
  function reinforce(id) {
    const {position,settings}=inspect();
    const gain=settings.reinforcement/(1+get(id).recall_count);
    db.prepare(`UPDATE will_memories SET strength=strength+?, last_recalled=?,
      recall_count=recall_count+1 WHERE id=?`).run(gain,position,id);
    return get(id);
  }

  function access(row,{position,settings}) {
    const age=position-(row.last_recalled??row.created);
    const weight=row.strength*(1+settings.impact*row.impact);
    return weight ? weight/(1+settings.decay*age/weight) : 0;
  }

  // Follow remembered experiences from an anchor until accessibility fades.
  function review(query,start) {
    const anchor=start??recall(query,1)[0]?.id;
    if (!anchor) return [];
    const now=inspect(), items=[];
    let peak=0;
    for (const row of db.prepare('SELECT * FROM will_memories WHERE id>=? ORDER BY id').iterate(anchor)) {
      if (!items.length && row.id!==anchor) throw Error('Unknown memory: '+anchor);
      const score=access(row,now);
      if (score<peak*now.settings.fade || !score) break;
      peak=Math.max(peak,score);
      items.push(record({...row,access:score}));
      if (items.length===20) break;
    }
    return items;
  }

  // Keep the strongest path. A cycle cannot amplify its own signal.
  function spread(rows,settings) {
    let frontier=new Map(), peak=0;
    for (const row of rows) {
      if (!row.activation) continue;
      frontier.set(row,row.activation);
      peak=Math.max(peak,row.activation);
    }
    if (!peak) return;
    const cutoff=settings.spreadCutoff*peak;
    const graph=new Map(rows.map(row=>[row.id,{row,links:[]}]));
    for (const {a,b,strength} of db.prepare('SELECT * FROM will_associations').iterate()) {
      const left=graph.get(a), right=graph.get(b);
      left.links.push([right.row,strength]);
      right.links.push([left.row,strength]);
    }
    while (frontier.size) {
      const next=new Map();
      for (const [row,level] of frontier) {
        const gain=row.access*settings.association;
        const outgoing=level*(gain/(1+gain));
        for (const [neighbor,strength] of graph.get(row.id).links) {
          const signal=outgoing*strength;
          if (signal<cutoff || signal<=neighbor.activation || !neighbor.access) continue;
          neighbor.activation=signal;
          next.set(neighbor,signal);
        }
      }
      frontier=next;
    }
  }

  // Activation lasts for one search. Only explicit reinforcement changes strength.
  function recall(query='',limit=5) {
    if (!Number.isInteger(limit) || limit<0 || limit>20) throw Error('Recall limit must be 0–20.');
    if (!limit) return [];
    const now=inspect(), {settings}=now;
    const terms=words(query).difference(words(settings.ignore));
    const browse=!query.trim();
    if (!browse && !terms.size) return [];
    const rows=db.prepare('SELECT * FROM will_memories').all();
    for (const row of rows) {
      row.access=access(row,now);
      if (browse) row.activation=1;
      else if (!row.access) row.activation=0;
      else {
        const tokens=words(row.content);
        row.activation=tokens.intersection(terms).size/Math.sqrt(tokens.size||1);
      }
    }
    if (!browse && settings.association) spread(rows,settings);
    const score=row=>row.access*row.activation;
    return rows.filter(row=>browse || score(row)>0).sort((a,b)=>score(b)-score(a) || b.id-a.id)
      .slice(0,limit).map(record);
  }
  // Time public searches only, never internal reads made during writes or review.
  const searchTimes={};
  function timed(kind,search) {
    return (...args)=>{
      const start=performance.now();
      const result=search(...args);
      const elapsed=performance.now()-start;
      const stats=searchTimes[kind]??={count:0,meanMs:0};
      stats.count++;
      stats.lastMs=elapsed;
      stats.meanMs+=(elapsed-stats.meanMs)/stats.count;
      return result;
    };
  }
  const revisions={
    list:()=>JSON.parse(db.prepare('SELECT revisions FROM will_internal WHERE id=1').get().revisions??'[]'),
    save(record) {
      const records=[...this.list(),record].slice(-12);
      db.prepare('UPDATE will_internal SET revisions=? WHERE id=1').run(JSON.stringify(records));
    }
  };
  return {revisions,drives,goals,inspect,configure,experience,setState,removeState:key=>setState(key,undefined),
    stateCapacity:(state=inspect().state)=>capacity(JSON.stringify(state).length,stateLimit()),
    randomPair:()=>db.prepare('SELECT id,content FROM will_memories ORDER BY random() LIMIT 2').all(),
    count:()=>db.prepare('SELECT count(*) AS total FROM will_memories').get().total,
    remember,revise,forget,associate,reinforce,close:()=>{drives?.close();db.close();},
    get:timed('byId',get),recall:timed('recall',recall),review:timed('review',review),
    spontaneous:timed('spontaneous',recall),searchTimes:()=>structuredClone(searchTimes)};
}

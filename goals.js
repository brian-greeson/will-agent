// Goals share the snapshot lifecycle of memory but never occupy state or recall.
export function openGoals(db) {
  db.exec(`
    BEGIN;
    CREATE TABLE IF NOT EXISTS will_goals (
      id INTEGER PRIMARY KEY, objective TEXT NOT NULL, motivation TEXT NOT NULL,
      doneWhen TEXT NOT NULL, nextStep TEXT NOT NULL, startedAt REAL NOT NULL,
      updatedAt REAL NOT NULL, status TEXT NOT NULL
        CHECK(status IN ('active','paused','blocked','completed','abandoned'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_goal ON will_goals(status) WHERE status='active';
    CREATE TABLE IF NOT EXISTS will_goal_events (
      id INTEGER PRIMARY KEY, goalId INTEGER NOT NULL REFERENCES will_goals(id),
      position REAL NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL, changes TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS goal_history ON will_goal_events(goalId,id);
    COMMIT;
  `);
  const fields=['objective','motivation','doneWhen','nextStep'];
  const get=id=>db.prepare('SELECT * FROM will_goals WHERE id=?').get(id);
  const active=()=>db.prepare("SELECT * FROM will_goals WHERE status='active'").get();
  function clean(value,required=true) {
    if (typeof value!=='string' || (required && !value.trim()) || value.trim().length>500)
      throw Error('Use up to 500 characters per goal field. Objective, doneWhen and progress must be nonempty.');
    return value.trim();
  }
  function review({id,status,offset=0}={}) {
    if (!Number.isSafeInteger(offset) || offset<0) throw Error('Invalid offset.');
    if (id!==undefined) {
      const goal=get(id);
      if (!goal) throw Error('Unknown goal.');
      const rows=db.prepare('SELECT position,status,note,changes FROM will_goal_events WHERE goalId=? ORDER BY id DESC LIMIT 5 OFFSET ?').all(id,offset);
      const progress=rows.slice(0,4).map(({changes,...row})=>({...row,changes:JSON.parse(changes)}));
      return {goal,progress,nextOffset:rows.length>4?offset+4:null};
    }
    const rows=db.prepare(`SELECT id,objective,status,updatedAt FROM will_goals
      WHERE (? IS NULL OR status=?) ORDER BY status='active' DESC,updatedAt DESC,id DESC LIMIT 11 OFFSET ?`)
      .all(status??null,status??null,offset);
    return {goals:rows.slice(0,10),nextOffset:rows.length>10?offset+10:null};
  }
  function summary() {
    const goal=active();
    const latestProgress=goal ? db.prepare('SELECT position,note FROM will_goal_events WHERE goalId=? ORDER BY id DESC LIMIT 2').all(goal.id) : [];
    const deferred=db.prepare("SELECT count(*) AS n FROM will_goals WHERE status IN ('paused','blocked')").get().n;
    return {active:goal??null,latestProgress,deferred};
  }
  function save(args,creating) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const old=creating?null:get(args.id);
      if (!creating && !old) throw Error('Unknown goal. Use review_goals to check IDs.');
      if (old && ['completed','abandoned'].includes(old.status)) throw Error('This goal is closed.');
      const status=creating?'active':args.status??old.status;
      const current=active();
      if (status==='active' && current && current.id!==old?.id)
        throw Error('Goal '+current.id+' is active. Update its status before activating another.');
      const position=db.prepare('SELECT position FROM will_internal').get().position;
      const values={},changes={};
      for (const field of fields) {
        const value=clean(args[field]??old?.[field]??'',field==='objective'||field==='doneWhen');
        values[field]=value;
        if (value!==old?.[field]) changes[field]=value;
      }
      const note=creating?'Goal created':clean(args.progress);
      const params=[...fields.map(k=>values[k]),status,position];
      let id=args.id;
      if (creating) {
        id=db.prepare('INSERT INTO will_goals(objective,motivation,doneWhen,nextStep,status,updatedAt,startedAt) VALUES(?,?,?,?,?,?,?)')
          .run(...params,position).lastInsertRowid;
      } else {
        db.prepare('UPDATE will_goals SET objective=?,motivation=?,doneWhen=?,nextStep=?,status=?,updatedAt=? WHERE id=?')
          .run(...params,id);
      }
      db.prepare('INSERT INTO will_goal_events(goalId,position,status,note,changes) VALUES(?,?,?,?,?)')
        .run(id,position,status,note,JSON.stringify(changes));
      const goal=get(id);
      db.exec('COMMIT');
      return {goal,progress:note};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {summary,review,create:args=>save(args,true),update:args=>save(args,false)};
}

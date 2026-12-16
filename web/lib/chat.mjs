import {check,uuid} from './validate.mjs';

function clean(turn){
  check(turn && uuid(turn.thread) && uuid(turn.id));
  const {thread,id,question,answer,model,time,reference}=turn;
  if(turn.deleted===true){
    check(id===thread);
    return {thread,id,deleted:true};
  }
  check(id!==thread && Number.isSafeInteger(time) && time>0 && time<8640000000000000);
  check(typeof question==='string' && question.trim() && question.length<=16000);
  check(typeof answer==='string' && typeof model==='string' && model.length<=300);
  const data={thread,id,time,question,answer,model};
  if(turn.interrupted===true)data.interrupted=true;
  if(reference){
    check(['quote','page','shot'].includes(reference.type));
    data.reference={type:reference.type};
    if(reference.type==='quote'){
      check(typeof reference.text==='string' && reference.text.length<=32000);
      data.reference.text=reference.text;
    }
    if(reference.type==='page'){
      check(typeof reference.url==='string' && /^https?:\/\//i.test(reference.url) && reference.url.length<=8192);
      data.reference.url=reference.url;
    }
  }
  check(Buffer.byteLength(JSON.stringify(data))<=480000);
  return data;
}

export async function syncChats(sql,user,input,storageLock,quota){
  const {after,items}=input;
  check(typeof after==='string' && /^\d{1,18}$/.test(after));
  check(Array.isArray(items) && items.length<=12);
  const rows=items.map(clean);
  const pull=sql`SELECT thread,id,body,rev::text AS cursor FROM yz_chat
    WHERE owner=${user} AND rev>${after} ORDER BY rev LIMIT 5`;
  let changes;
  if(rows.length){
    const removed=rows.filter(x=>x.deleted).map(x=>x.thread);
    const ops=[storageLock()];
    if(removed.length){
      ops.push(sql`DELETE FROM yz_chat WHERE owner=${user} AND thread=ANY(${removed}::uuid[]) AND id<>thread`,
        sql`INSERT INTO yz_chat(owner,thread,id)
          SELECT ${user},t,t FROM unnest(${removed}::uuid[]) AS t ON CONFLICT DO NOTHING`);
    }
    const added=rows.filter(x=>!x.deleted);
    if(added.length)ops.push(sql`INSERT INTO yz_chat(owner,thread,id,body)
      SELECT ${user},(t->>'thread')::uuid,(t->>'id')::uuid,t
      FROM jsonb_array_elements(${JSON.stringify(added)}::jsonb) AS t
      WHERE NOT EXISTS (SELECT FROM yz_chat c WHERE c.owner=${user} AND c.thread=(t->>'thread')::uuid AND c.id=c.thread)
      ON CONFLICT DO NOTHING`);
    changes=(await sql.transaction([...ops,quota(!added.length),pull])).at(-1);
  }else changes=await pull;
  return {items:changes.map(r=>r.body||{id:r.id,thread:r.thread,deleted:true}),
    more:changes.length===5,after:changes.at(-1)?.cursor??after};
}

import {batch,check,noteBatch,uuid} from './validate.mjs';

// Note revisions are immutable. Freeze the first run of the day, even on cron retry.
export function archiveDaily(sql){
  return [
    sql`INSERT INTO yz_note_backup(owner,id,stamp,days,last_day,body)
      SELECT n.owner,n.id,n.stamp,ARRAY[current_date],current_date,n.body FROM yz_note n
      WHERE NOT n.deleted AND NOT EXISTS
        (SELECT 1 FROM yz_note_backup b WHERE b.owner=n.owner AND b.last_day=current_date)
      ON CONFLICT(owner,id,stamp) DO UPDATE SET last_day=current_date,
        days=ARRAY(SELECT d FROM unnest(yz_note_backup.days) d WHERE d>=current_date-29) || current_date`,
    sql`DELETE FROM yz_note_backup WHERE last_day<current_date-29`,
    sql`DELETE FROM yz_manual_backup WHERE created_at<now()-interval '30 days'`
  ];
}

async function save(sql,owner,{id,part,parts,clips,notes}){
  check(uuid(id)&&Number.isInteger(parts)&&parts>0&&parts<=64);
  check(Number.isInteger(part)&&part>=0&&part<parts);
  check(Array.isArray(clips)&&Array.isArray(notes)&&clips.length+notes.length>0&&clips.length+notes.length<=1000);
  check(new Set(clips.map(c=>c?.id)).size===clips.length);
  const safe=[];
  for(let i=0;i<clips.length;i+=20){
    for(const clip of batch(clips.slice(i,i+20))){
      check(!clip.deleted);
      safe.push({id:clip.id,...clip.body});
    }
  }
  const clean=notes.length?noteBatch(notes,1000):[];
  check(clean.every(n=>!n.deleted));
  const a=JSON.stringify(safe),b=JSON.stringify(clean);
  check(Buffer.byteLength(a)+Buffer.byteLength(b)<=950000);
  // Serialize per account. Only ordered, complete sets of immutable chunks are visible.
  const [,rows]=await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${owner}::text,248))`,
    sql`INSERT INTO yz_manual_backup(owner,backup,part,parts,clips,notes)
      SELECT ${owner}::uuid,${id}::uuid,${part}::int,${parts}::int,${a}::jsonb,${b}::jsonb
      WHERE (SELECT count(*) FROM yz_manual_backup WHERE owner=${owner} AND backup=${id}
        AND parts=${parts} AND created_at>now()-interval '1 hour')=${part}
      AND (${part}::int>0 OR (SELECT count(*) FROM yz_manual_backup
        WHERE owner=${owner} AND part=0 AND created_at>=now()-interval '30 days')<30)
      ON CONFLICT DO NOTHING RETURNING part`
  ]);
  return rows.length?{ok:true}:{error:'备份未完成，请刷新后重试。每个账号 30 天内最多发起 30 次手动备份。'};
}

export async function archive(sql,owner,action,input){
  if(action==='archive-save')return save(sql,owner,input);
  if(action==='archive-list'){
    const [manual,daily]=await sql.transaction([
      sql`SELECT backup AS id,min(created_at) AS time,max(parts) AS parts,
        sum(jsonb_array_length(clips))::int AS clips,sum(jsonb_array_length(notes))::int AS notes
        FROM yz_manual_backup WHERE owner=${owner} AND created_at>=now()-interval '30 days'
        GROUP BY backup HAVING count(*)=max(parts) AND min(parts)=max(parts) ORDER BY time DESC`,
      sql`WITH days AS (SELECT current_date-i AS day FROM generate_series(0,29) i)
        SELECT days.day::text,coalesce(d.total,0) AS clips,
          (SELECT count(*)::int FROM yz_note_backup b WHERE b.owner=${owner}
            AND days.day=ANY(b.days)) AS notes
        FROM days LEFT JOIN yz_backup_day d ON d.owner=${owner} AND d.day=days.day
        ORDER BY days.day DESC`
    ]);
    return {manual,daily:daily.filter(d=>d.clips||d.notes)};
  }
  check(action==='archive-read');
  const {id,part,day,kind,after}=input;
  if(id){
    check(uuid(id)&&Number.isInteger(part)&&part>=0&&part<64);
    const [row]=await sql`SELECT clips,notes FROM yz_manual_backup WHERE owner=${owner}
      AND backup=${id} AND part=${part} AND parts=(SELECT count(*) FROM yz_manual_backup
        WHERE owner=${owner} AND backup=${id} AND created_at>=now()-interval '30 days')`;
    check(row);
    return row;
  }
  check(typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&
    new Date(day).toISOString().slice(0,10)===day);
  check((kind==='clips'||kind==='notes')&&(after==null||uuid(after)));
  const rows=kind==='clips'?
    await sql`SELECT id,body FROM yz_backup b WHERE owner=${owner}
      AND ${day}::date BETWEEN greatest(first_day,current_date-29) AND last_day
      AND EXISTS(SELECT 1 FROM yz_backup_day d WHERE d.owner=b.owner AND d.day=${day}::date)
      AND (${after??null}::uuid IS NULL OR id>${after??null}) ORDER BY id LIMIT 8`:
    await sql`SELECT id,body FROM yz_note_backup WHERE owner=${owner}
      AND ${day}::date>=current_date-29 AND ${day}::date=ANY(days)
      AND (${after??null}::uuid IS NULL OR id>${after??null}) ORDER BY id LIMIT 8`;
  return {items:rows.map(({id,body})=>({...body,id}))};
}

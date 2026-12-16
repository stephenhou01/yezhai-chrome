import {syncChats} from './chat.mjs';
import {archive} from './archive.mjs';
import {membership,team,denied,lock,preview} from './team.mjs';
import {gateway} from './gateway.mjs';
import {createHash,randomBytes} from 'node:crypto';
import {BadInput,batch,preferences,secret,uuid,check,noteBatch} from './validate.mjs';

const random=()=>randomBytes(32).toString('base64url');
const hash=s=>createHash('sha256').update(s).digest('base64url');
const unauthorized=()=>Response.json({error:'请重新登录页摘。'},{status:401});
const json=data=>Response.json(data,{headers:{'Cache-Control':'private, no-store'}});

export async function handle(req,action,sql,webSession) {
  try {
    check(req.headers.get('Content-Type')?.split(';')[0]==='application/json');
    check(Number(req.headers.get('Content-Length')||0)<=(action==='gateway'?4200000:1024000));
    const input=await req.json();
    check(input && typeof input==='object');
    if(action==='invite-preview'){
      if(req.headers.get('origin')!==new URL(req.url).origin)return unauthorized();
      return await preview(sql,input.token);
    }
    if(action==='exchange') {
      check(secret(input.code) && secret(input.verifier));
      const token=random();
      const [row]=await sql`UPDATE yz_device d SET secret_hash=${hash(token)}, challenge=NULL,
        expires_at=least(s."expiresAt",now()+interval '30 days')
        FROM neon_auth.session s JOIN neon_auth."user" u ON s."userId"=u.id
        WHERE d.secret_hash=${hash(input.code)} AND d.challenge=${hash(input.verifier)}
        AND d.expires_at>now() AND d.session_id=s.id AND d.owner=u.id
        AND s."expiresAt">now() AND u."emailVerified" AND NOT coalesce(u.banned,false)
        RETURNING d.owner AS id,u.email`;
      return row?json({...row,token}):unauthorized();
    }

    const bearer=req.headers.get('Authorization');
    let user,device;
    if(bearer) {
      if(!/^Bearer [\w-]{43}$/.test(bearer)) return unauthorized();
      const [row]=await sql`SELECT d.id AS device,u.id,u.email FROM yz_device d
        JOIN neon_auth.session s ON d.session_id=s.id AND d.owner=s."userId"
        JOIN neon_auth."user" u ON u.id=d.owner
        WHERE d.secret_hash=${hash(bearer.slice(7))} AND d.challenge IS NULL
        AND d.expires_at>now() AND s."expiresAt">now() AND u."emailVerified" AND NOT coalesce(u.banned,false)`;
      if(!row) return unauthorized();
      user=row.id;
      device=row.device;
    } else {
      if(req.headers.get('origin')!==new URL(req.url).origin) return unauthorized();
      const web=await webSession();
      if(!web?.user?.emailVerified || !web.session?.id) return unauthorized();
      const [row]=await sql`SELECT u.id FROM neon_auth.session s JOIN neon_auth."user" u ON u.id=s."userId"
        WHERE s.id=${web.session.id} AND u.id=${web.user.id} AND s."expiresAt">now()
        AND u."emailVerified" AND NOT coalesce(u.banned,false)`;
      if(!row) return unauthorized();
      user=row.id;
      if(action==='authorize') {
        check(secret(input.challenge));
        const code=random();
        await sql.transaction([
          sql`DELETE FROM yz_device WHERE owner=${user} AND expires_at<=now()`,
          sql`INSERT INTO yz_device(owner,session_id,secret_hash,challenge,expires_at)
            VALUES(${user},${web.session.id},${hash(code)},${input.challenge},now()+interval '90 seconds')`
        ]);
        return json({code});
      }
      if(action==='devices') {
        return json(await sql`SELECT id,issued_at,expires_at FROM yz_device WHERE owner=${user}
          AND expires_at>now() AND challenge IS NULL ORDER BY issued_at DESC`);
      }
      if(action==='revoke') {
        check(uuid(input.id));
        await sql`DELETE FROM yz_device WHERE owner=${user} AND id=${input.id}`;
        return json({ok:true});
      }
    }
    const m=await membership(sql,user);
    if(['team','join','invite','member','remove-member','cancel-invite','pool'].includes(action)){
      return device&&!(action==='invite'&&input.days===7&&input.uses===1&&input.shares)?denied():await team(sql,user,m,action,input);
    }
    if(m?.disabled&&['push','notes-push','recover','archive-save'].includes(action))return denied();
    const storageLock=()=>lock(sql,m?.owner||user);
    const quota=removing=>sql`SELECT yz_check_space(${user},${m?.version??null},${removing})`;
    if(action==='chat-sync'){
      if(m?.disabled)return denied();
      return json(await syncChats(sql,user,input,storageLock,quota));
    }
    if(action.startsWith('archive-')){
      const result=await archive(sql,user,action,input);
      return result.error?Response.json(result,{status:409}):json(result);
    }
    if(['connections','host','unhost','gateway'].includes(action)){
      return gateway(sql,user,device,action,input,req.signal,m);
    }
    if(action==='logout' && device) {
      await sql`DELETE FROM yz_device WHERE owner=${user} AND id=${device}`;
      return json({ok:true});
    }
    if(action==='profile'){
      const [profile]=await sql`SELECT u."createdAt" AS joined,p.nickname,p.avatar,p.zodiac,p.version
        FROM neon_auth."user" u LEFT JOIN yz_profile p ON p.owner=u.id WHERE u.id=${user}`;
      return json(profile);
    }
    if(action==='profile-save'){
      const {nickname,zodiac,version}=input;
      // Older clients only render six avatars. Keep a matching fallback for them.
      check(zodiac===undefined || (Number.isInteger(zodiac)&&zodiac>=0&&zodiac<12));
      const avatar=zodiac===undefined?input.avatar:[0,5,0,3,4,4,1,3,5,2,1,5][zodiac];
      check(typeof nickname==='string' && nickname.trim()===nickname && nickname.length>0 &&
        Array.from(nickname).length<=24 && !/[\u0000-\u001f\u007f]/.test(nickname));
      check(Number.isInteger(avatar)&&avatar>=0&&avatar<6&&(!version||uuid(version)));
      const [row]=await sql`INSERT INTO yz_profile(owner,nickname,avatar,zodiac) VALUES(${user},${nickname},${avatar},${zodiac??null})
        ON CONFLICT(owner) DO UPDATE SET nickname=excluded.nickname,avatar=excluded.avatar,version=gen_random_uuid(),
          zodiac=CASE WHEN excluded.zodiac IS NULL AND yz_profile.avatar=excluded.avatar
            THEN yz_profile.zodiac ELSE excluded.zodiac END
        WHERE yz_profile.version=${version||null} RETURNING nickname,avatar,zodiac,version`;
      return row?json(row):Response.json({error:'个人资料已在其他设备更新，请重新打开侧栏。'},{status:409});
    }
    if(action==='status') {
      const [stats]=await sql`SELECT count(*) FILTER(WHERE NOT deleted)::int AS count,
        count(*) FILTER(WHERE deleted AND body IS NOT NULL AND changed_at>now()-interval '30 days')::int AS removed,
        max(changed_at) AS updated FROM yz_clip WHERE owner=${user}`;
      const [config]=await sql`SELECT prefs,version FROM yz_config WHERE owner=${user}`;
      return json({id:user,...stats,role:m?'member':'owner',paused:m?.disabled,config});
    }
    if(action==='config') {
      check(!input.version || uuid(input.version));
      const prefs=preferences(input.prefs);
      const [row]=await sql`INSERT INTO yz_config(owner,prefs) VALUES(${user},${JSON.stringify(prefs)}::jsonb)
        ON CONFLICT(owner) DO UPDATE SET prefs=excluded.prefs,version=gen_random_uuid()
        WHERE yz_config.version=${input.version||null} RETURNING version`;
      return row?json(row):Response.json({error:'其他设备已修改设置，请刷新后重试。'},{status:409});
    }
    if(action==='notes-push'){
      const notes=noteBatch(input.items);
      await sql.transaction([
        storageLock(),
        sql`INSERT INTO yz_note(owner,id,stamp,deleted,body)
          SELECT ${user},(n->>'id')::uuid,n->>'stamp',COALESCE((n->>'deleted')::boolean,false),n
          FROM jsonb_array_elements(${JSON.stringify(notes)}::jsonb) AS n
          ON CONFLICT(owner,id) DO UPDATE SET stamp=excluded.stamp,body=excluded.body,deleted=excluded.deleted,rev=DEFAULT
          WHERE (excluded.deleted AND NOT yz_note.deleted)
             OR (excluded.deleted=yz_note.deleted AND excluded.stamp>yz_note.stamp)`,
        quota(notes.every(n=>!!n.deleted))
      ]);
      return json({ok:true});
    }
    if(action==='notes-pull'){
      check(/^\d{1,18}$/.test(String(input.after)) && ['number','string'].includes(typeof input.after));
      const rows=await sql`SELECT rev::text AS cursor,body FROM yz_note WHERE owner=${user} AND rev>${input.after} ORDER BY rev LIMIT 10`;
      return json({items:rows.map(row=>row.body),after:rows.at(-1)?.cursor??input.after,more:rows.length===10});
    }
    if(action==='push') {
      const items=batch(input.items);
      // Serialize writes per owner before allocating revisions, including deletion markers.
      await sql.transaction([
        storageLock(),
        sql`INSERT INTO yz_clip(owner,id,body,deleted)
          SELECT ${user},id,body,deleted FROM jsonb_to_recordset(${JSON.stringify(items)}::jsonb)
          AS changes(id uuid, body jsonb, deleted boolean)
          ON CONFLICT(owner,id) DO UPDATE SET deleted=true,changed_at=now(),rev=DEFAULT
          WHERE excluded.deleted AND NOT yz_clip.deleted`,
        sql`UPDATE yz_clip SET body=NULL WHERE owner=${user} AND deleted AND body IS NOT NULL
          AND changed_at<=now()-interval '30 days'`,
        quota(items.every(i=>i.deleted))
      ]);
      return json({ok:true});
    }
    if(action==='pull') {
      check(/^\d{1,18}$/.test(String(input.after)) && ['number','string'].includes(typeof input.after));
      const rows=await sql`SELECT id,rev::text AS cursor,CASE WHEN deleted THEN NULL ELSE body END AS body
        FROM yz_clip WHERE owner=${user} AND rev>${input.after} ORDER BY rev ASC LIMIT 10`;
      return json({items:rows.map(({id,body})=>body?{...body,id}:{id,deleted:true}),
        ...(input.progress===true?{revisions:rows.map(row=>row.cursor)}:{}),
        after:rows.at(-1)?.cursor??input.after,more:rows.length===10});
    }
    if(action==='backups') {
      return json(await sql`SELECT day::text AS day,total FROM yz_backup_day
        WHERE owner=${user} AND day>=current_date-29 ORDER BY day DESC`);
    }
    if(action==='snapshot') {
      check(typeof input.day==='string' && /^\d{4}-\d{2}-\d{2}$/.test(input.day));
      check(uuid(input.after));
      const rows=await sql`SELECT b.id,b.body FROM yz_backup b
        JOIN yz_backup_day d ON b.owner=d.owner AND d.day BETWEEN b.first_day AND b.last_day
        WHERE b.owner=${user} AND d.day::text=${input.day} AND d.day>=current_date-29
        AND b.id>${input.after} ORDER BY b.id LIMIT 10`;
      return json({items:rows.map(r=>r.body),after:rows.at(-1)?.id,more:rows.length===10});
    }
    if(action==='trash') {
      return json(await sql`SELECT id,left(body->>'question',80) AS question,changed_at FROM yz_clip
        WHERE owner=${user} AND deleted AND body IS NOT NULL AND changed_at>now()-interval '30 days'
        ORDER BY changed_at DESC LIMIT 100`);
    }
    if(action==='recover') {
      check(uuid(input.id));
      const [,rows]=await sql.transaction([
        storageLock(),
        sql`WITH saved AS (UPDATE yz_clip SET body=NULL WHERE id=${input.id} AND owner=${user}
            AND deleted AND body IS NOT NULL AND changed_at>now()-interval '30 days'
            RETURNING owner)
          INSERT INTO yz_clip(owner,id,body,deleted)
          SELECT saved.owner,gen_random_uuid(),old.body,false FROM saved JOIN yz_clip old
          ON old.owner=saved.owner AND old.id=${input.id} RETURNING id`,quota(false)
      ]);
      return json({restored:rows.length});
    }
    return Response.json({error:'未知操作'},{status:404});
  } catch(e) {
    if(e.code==='YZ403')return denied();
    if(e.code==='YZ413')return Response.json({error:'共享空间不足，请减少同步内容或联系主账号。'},{status:413});
    if(e instanceof BadInput || e instanceof SyntaxError) return Response.json({error:'请检查提交的数据格式或大小。'},{status:400});
    console.error('cloud', action, e.code || e.name);
    return Response.json({error:'服务暂不可用，请稍后重试。'},{status:503});
  }
}

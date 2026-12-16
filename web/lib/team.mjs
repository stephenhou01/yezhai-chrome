import {randomBytes,createHash} from 'node:crypto';
import {check,uuid,secret} from './validate.mjs';
import {validModel} from './shared/ai.js';
import {json} from './credentials.mjs';

const digest=s=>createHash('sha256').update(s).digest('hex');
const int=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
export const denied=()=>json({error:'当前账号没有此权限，或共享服务已暂停。'},403);
const conflict=()=>json({error:'账号或邀请状态已变化，请刷新后重试。'},409);
export const lock=(sql,id)=>sql`SELECT pg_advisory_xact_lock(hashtextextended(${id}::text,0))`;
function permissions(shares={}){
  const keys=['bailian','openai','baidu','dropbox'];
  check(shares && typeof shares==='object' && !Array.isArray(shares) &&
    Object.keys(shares).every(k=>keys.includes(k) && typeof shares[k]==='boolean'));
  return JSON.stringify(Object.fromEntries(keys.map(k=>[k,shares[k]===true])));
}
export async function preview(sql,token){
  check(secret(token));
  const [row]=await sql`SELECT i.shares,left(u.email,1)||'***@'||split_part(u.email,'@',2) AS host
    FROM yz_invite i JOIN neon_auth."user" u ON u.id=i.owner
    WHERE digest=${digest(token)} AND NOT revoked AND used<max_uses
      AND (expires_at IS NULL OR expires_at>now()) AND u."emailVerified" AND NOT coalesce(u.banned,false)`;
  return json({valid:!!row,host:row?.host,shares:row?.shares});
}

export async function membership(sql,id){
  const [m]=await sql`SELECT m.*, (m.paused OR coalesce(u.banned,false) OR NOT u."emailVerified") AS disabled
    FROM yz_member m JOIN neon_auth."user" u ON u.id=m.owner WHERE m.member=${id}`;
  return m;
}

export async function overview(sql,user,m){
  const owner=m?.owner||user;
  const rows=await sql`WITH clock AS (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today)
    SELECT m.member AS id,u.email,m.version,m.shares,m.paused,m.daily,m.monthly::int,m.output,m.space_mb,m.model,
      yz_bytes(m.member)::float8 AS bytes,
      coalesce(sum(requests) FILTER(WHERE day=today),0)::int AS today,
      coalesce(sum(requests),0)::int AS requests,
      coalesce(sum(input_tokens),0)::float8 AS input,
      coalesce(sum(output_tokens),0)::float8 AS generated,
      coalesce(sum(reserved),0)::float8 AS reserved,
      coalesce(sum(usd),0)::float8 AS usd,coalesce(sum(unpriced),0)::int AS unpriced
    FROM yz_member m JOIN neon_auth."user" u ON u.id=m.member CROSS JOIN clock
    LEFT JOIN yz_usage a ON a.owner=m.owner AND a.member=m.member AND day>=date_trunc('month',today)
    WHERE m.owner=${owner} AND (${!m} OR m.member=${user})
    GROUP BY m.member,u.email,m.joined_at ORDER BY m.joined_at DESC`;
  if(m){
    const row=rows[0];
    return {role:'member',shares:m.shares,paused:!!m.disabled||!row,today:row?.today,daily:row?.daily,
      tokens:row?row.input+row.generated:0,monthly:row?.monthly,reserved:row?.reserved};
  }
  const [pool]=await sql`SELECT space_mb FROM yz_pool WHERE owner=${user}`;
  const invites=await sql`SELECT id,expires_at,max_uses,used,shares FROM yz_invite WHERE owner=${user}
    AND NOT revoked AND (expires_at IS NULL OR expires_at>now()) AND used<max_uses ORDER BY created_at DESC`;
  return {role:'owner',invites,members:rows,space_mb:pool?.space_mb??1024};
}

export async function team(sql,user,m,action,input){
  if(action==='team')return json(await overview(sql,user,m));
  if(m)return denied();
  // Serialize transitions to prevent reciprocal invitations and use-count races.
  const gate=sql`SELECT pg_advisory_xact_lock(22348902)`;
  if(action==='invite'){
    const {days,uses}=input;
    if(input.shares&&('ai' in Object(input.shares)||'config' in Object(input.shares)))
      return json({error:'邀请权限已拆分。请升级页摘至 2.6.1 或刷新账号中心后再创建邀请。'},409);
    check([0,1,7,30].includes(days)&&int(uses,1,100));
    const token=randomBytes(32).toString('base64url');
    const [,,rows]=await sql.transaction([gate,
      sql`INSERT INTO yz_pool(owner) SELECT ${user}::uuid WHERE NOT EXISTS
        (SELECT FROM yz_member WHERE member=${user}) ON CONFLICT DO NOTHING`,
      sql`INSERT INTO yz_invite(owner,digest,expires_at,max_uses,shares)
        SELECT ${user}::uuid,${digest(token)},now()+nullif(${days}::int,0)*interval '1 day',${uses},${permissions(input.shares)}::jsonb
        WHERE NOT EXISTS (SELECT FROM yz_member WHERE member=${user}) RETURNING id`]);
    return rows.length?json({token}):denied();
  }
  if(action==='join'){
    check(secret(input.token));
    const [i]=await sql`SELECT owner FROM yz_invite WHERE digest=${digest(input.token)}`;
    if(!i||i.owner===user)return conflict();
    const result=await sql.transaction([gate,lock(sql,user),lock(sql,i.owner),
      sql`WITH accepted AS (
        INSERT INTO yz_member(owner,member,shares)
        SELECT i.owner,${user},i.shares FROM yz_invite i JOIN neon_auth."user" u ON i.owner=u.id
        WHERE digest=${digest(input.token)} AND NOT revoked AND used<max_uses
          AND (expires_at IS NULL OR expires_at>now()) AND u."emailVerified" AND NOT coalesce(u.banned,false)
          AND NOT EXISTS(SELECT FROM yz_member WHERE member=i.owner OR owner=${user})
          AND NOT EXISTS(SELECT FROM yz_invite WHERE owner=${user} AND NOT revoked AND used<max_uses
            AND (expires_at IS NULL OR expires_at>now()))
        ON CONFLICT DO NOTHING RETURNING member)
        UPDATE yz_invite SET used=used+1 WHERE digest=${digest(input.token)}
          AND EXISTS(SELECT FROM accepted) RETURNING id`,
      sql`SELECT yz_check_space(member,version,false) FROM yz_member WHERE member=${user}`]);
    return result[3].length?json({ok:true}):json({error:'邀请已失效，或当前账号仍有成员或有效邀请。'},409);
  }
  if(action==='pool'){
    check(int(input.space_mb,1,1048576));
    const [,,rows]=await sql.transaction([gate,lock(sql,user),sql`INSERT INTO yz_pool(owner,space_mb)
      SELECT ${user}::uuid,${input.space_mb}::int WHERE NOT EXISTS(SELECT FROM yz_member WHERE member=${user})
      ON CONFLICT(owner) DO UPDATE SET space_mb=excluded.space_mb RETURNING owner`]);
    return rows.length?json({ok:true}):denied();
  }
  const {id}=input;
  check(uuid(id));
  // Stale tabs must not restore revoked scopes or edit a rejoined account.
  if((action==='member'||action==='remove-member')&&!uuid(input.version))return conflict();
  let query;
  if(action==='cancel-invite')query=sql`UPDATE yz_invite SET revoked=true WHERE owner=${user} AND id=${id} RETURNING id`;
  if(action==='remove-member')query=sql`DELETE FROM yz_member WHERE member=${id} AND owner=${user} AND version=${input.version} RETURNING member`;
  if(action==='member'){
    const {daily,monthly,output,space_mb,model,paused}=input;
    check(int(daily,0,100000)&&int(monthly,0,1e9)&&int(output,16,128000)&&int(space_mb,0,1048576)
      && (model===''||validModel(model)) && typeof paused==='boolean');
    query=sql`UPDATE yz_member SET daily=${daily},monthly=${monthly},output=${output},space_mb=${space_mb},
      shares=coalesce(${input.shares===undefined?null:permissions(input.shares)}::jsonb,shares),
      model=${model},paused=${paused},version=gen_random_uuid() WHERE member=${id} AND owner=${user} AND version=${input.version} RETURNING member`;
  }
  check(query);
  const [,,rows]=await sql.transaction([gate,lock(sql,user),query]);
  return rows.length?json({ok:true}):conflict();
}

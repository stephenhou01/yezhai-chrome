import {estimate} from './shared/usage.js';
import {lock} from './team.mjs';

// Reserve before opening the provider stream. Bytes plus overhead are a
// conservative estimate for text. Images have a separate allowance.
export async function reserve(sql,m,{question,source,history},config){
  const text=[question,source?.text,source?.url,...history.map(v=>v.content)].join('');
  const amount=Buffer.byteLength(text)+1024+(source?.image?32768:0)+config.maxOutputTokens;
  const {member,owner}=m;
  const [,rows]=await sql.transaction([lock(sql,member),
    sql`WITH clock AS (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today)
      INSERT INTO yz_usage(owner,member,day,requests,reserved)
      SELECT owner,member,today,1,${amount} FROM yz_member m CROSS JOIN clock
      WHERE m.member=${member} AND m.version=${m.version} AND NOT paused
        AND coalesce((SELECT requests FROM yz_usage WHERE owner=m.owner AND member=m.member AND day=today),0)<m.daily
        AND coalesce((SELECT sum(input_tokens+output_tokens+reserved) FROM yz_usage WHERE owner=m.owner
          AND member=m.member AND day>=date_trunc('month',today)),0)+${amount}<=m.monthly
      ON CONFLICT(owner,member,day) DO UPDATE SET requests=yz_usage.requests+1,
        reserved=yz_usage.reserved+excluded.reserved RETURNING day::text`]);
  if(!rows.length)return null;
  return async usage=>{
    if(!usage)return; // No receipt (including disconnects): retain the reservation.
    const usd=config.openaiModel?estimate(config.openaiModel,usage):null;
    await sql`UPDATE yz_usage SET reserved=reserved-${amount},input_tokens=input_tokens+${usage.input},
      output_tokens=output_tokens+${usage.output},usd=usd+${usd??0},unpriced=unpriced+${usd===null?1:0}
      WHERE owner=${owner} AND member=${member} AND day=${rows[0].day}`;
  };
}

import {neon} from '@neondatabase/serverless';
import {backup} from '../../../lib/daily.mjs';
export const dynamic='force-dynamic';
export async function GET(req) {
  if(!process.env.CRON_SECRET || req.headers.get('authorization')!=='Bearer '+process.env.CRON_SECRET)
    return new Response(null,{status:401});
  await backup(neon(process.env.DATABASE_URL));
  return Response.json({ok:true});
}

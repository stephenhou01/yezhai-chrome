import {neon} from '@neondatabase/serverless';
import {releases} from '../../../lib/releases.mjs';
export const dynamic='force-dynamic';
export async function GET(req){
  try { return await releases(req,neon(process.env.DATABASE_URL)) }
  catch { return Response.json({error:'发布服务暂不可用'},{status:503}) }
}
export const POST=GET;

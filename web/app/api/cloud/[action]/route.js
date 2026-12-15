import {neon} from '@neondatabase/serverless';
import {auth} from '../../../../lib/auth';
import {handle} from '../../../../lib/cloud.mjs';

export async function POST(request,{params}) {
  const {action}=await params;
  return handle(request,action,neon(process.env.DATABASE_URL),async()=> (await auth.getSession()).data);
}

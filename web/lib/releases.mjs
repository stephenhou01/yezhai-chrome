import {createPublicKey,createHash,verify} from 'node:crypto';
import {publicKey,channelHash} from './release-key.mjs';
export const id='eafjanbmbhkipihmlkfifdaackbjbapc';
const key=createPublicKey({key:Buffer.from(publicKey,'base64'),format:'der',type:'spki'});
const sha=x=>createHash('sha256').update(x).digest('hex');
export function rank(v) {
  if(typeof v!=='string'||!/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(v))return 0;
  const parts=v.split('.').map(Number);
  return parts.some(x=>x>65535)?0:parts.reduce((a,b)=>a*65536+b,0);
}
export function valid({header,signature,files,zip},signer=key) {
  try {
    if(typeof header!=='string'||header.length>2048||typeof signature!=='string'||signature.length!==88 ||
       typeof files!=='string'||typeof zip!=='string'||files.length>1700000||zip.length>1500000)return false;
    if(!verify('sha256',Buffer.from(header),{key:signer,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64')))return false;
    const h=JSON.parse(header);
    return h.id===id && h.protocol===1 && rank(h.version)>0 && typeof h.notes==='string' && h.notes.length<=240 &&
      sha(files)===h.digest && sha(Buffer.from(zip,'base64'))===h.zipDigest;
  } catch {return false}
}
export async function releases(req,sql){
  const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
  if(sha(req.headers.get('X-Yezhai-Channel')||'')!==channelHash)return reply({},404);
  if(req.method==='POST'){
    if(Number(req.headers.get('content-length'))>3500000)return reply({},413);
    const input=await req.json().catch(()=>null);
    if(!input || !valid(input))return reply({},403);
    const {header,signature,files,zip}=input;
    const {version}=JSON.parse(header);
    const [row]=await sql`INSERT INTO yz_release(singleton,version_rank,header,signature,files,zip)
      VALUES(true,${rank(version)},${header},${signature},${files},${zip})
      ON CONFLICT(singleton) DO UPDATE SET version_rank=excluded.version_rank,header=excluded.header,
        signature=excluded.signature,files=excluded.files,zip=excluded.zip,published_at=now()
      WHERE excluded.version_rank>yz_release.version_rank RETURNING version_rank`;
    return row?reply({version},201):reply({error:'版本已存在或过低'},409);
  }
  const query=new URL(req.url).searchParams;
  const part=query.get('part'),version=rank(query.get('version'));
  if(part){
    if(!version || !['files','zip'].includes(part))return reply({},400);
    const [row]=part==='files'?await sql`SELECT files FROM yz_release WHERE version_rank=${version}`:
      await sql`SELECT zip FROM yz_release WHERE version_rank=${version}`;
    return row?reply(row):reply({},409);
  }
  const [row]=await sql`SELECT header,signature FROM yz_release WHERE singleton`;
  return reply(row||{empty:true});
}

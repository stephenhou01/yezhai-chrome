import {randomBytes,randomUUID,createCipheriv,createDecipheriv} from 'node:crypto';
import {check,uuid,preferences} from './validate.mjs';

const names=['openai','bailian','dropbox','baidu'];
export const isAI=p=>p==='openai'||p==='bailian';
export const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
export const changed=()=>json({error:'托管状态已更新，请重新打开侧栏。'},409);
const text=(s,max=8192)=>typeof s==='string' && s.length>0 && s.length<=max && !/[\s\0]/.test(s);

function key() {
  const value=process.env.YEZHAI_VAULT_KEY_V1;
  if(!/^[\da-f]{64}$/.test(value||''))throw Error('Missing vault key');
  return Buffer.from(value,'hex');
}
const aad=(owner,provider,rev)=>Buffer.from(['yezhai','1',owner,provider,rev].join(':'));
export function seal(user,provider,rev,data){
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key(),iv);
  cipher.setAAD(aad(user,provider,rev));
  const body=Buffer.concat([cipher.update(JSON.stringify(data),'utf8'),cipher.final()]);
  return 'v1.'+Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64url');
}
export function unseal(user,{provider,revision,sealed}){
  if(!sealed.startsWith('v1.'))throw Error('Unknown key version');
  const buf=Buffer.from(sealed.slice(3),'base64url');
  const cipher=createDecipheriv('aes-256-gcm',key(),buf.subarray(0,12));
  cipher.setAuthTag(buf.subarray(12,28));
  cipher.setAAD(aad(user,provider,revision));
  return JSON.parse(Buffer.concat([cipher.update(buf.subarray(28)),cipher.final()]).toString());
}

export function metadata(user,row) {
  const data=unseal(user,row);
  const {provider,revision,updated_at}=row;
  const common={provider,revision,updated_at};
  if(isAI(provider))return {...common,model:data.model,policy:data.policy,allowed:data.allowed,mask:'••••'+data.key.slice(-4),
    maxOutputTokens:data.maxOutputTokens,reasoningEffort:data.reasoningEffort};
  if(provider==='dropbox')return {...common,clientId:data.clientId};
  return {...common,clientId:data.clientId,appName:data.appName,sync:data.sync,expiresAt:data.expiresAt,renewable:!!data.refresh};
}

export async function describe(sql,user) {
  const rows=await sql`SELECT provider,revision,sealed,updated_at FROM yz_credential WHERE owner=${user} ORDER BY updated_at DESC`;
  return rows.map(row=>metadata(user,row));
}

const invalidGrant=()=>new DOMException('百度授权失效。','AuthorizationError');
async function baiduTokens(clientId,clientSecret,params) {
  const res=await fetch('https://openapi.baidu.com/oauth/2.0/token',{
    method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),
    body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,...params})
  });
  const data=await res.json();
  if(!res.ok || !text(data.access_token) || !text(data.refresh_token) ||
    !Number.isSafeInteger(Number(data.expires_in)) || Number(data.expires_in)<60 ||
    (data.scope && !data.scope.split(/[ ,]+/).includes('netdisk')))throw invalidGrant();
  return {token:data.access_token,refresh:data.refresh_token,clientSecret,expiresAt:Date.now()+Number(data.expires_in)*1000};
}

async function normalize(provider,data) {
  check(data && typeof data==='object');
  if(isAI(provider)){
    const {policy,maxOutputTokens,reasoningEffort}=preferences(data);
    check(text(data.key,1024) && data.key.length>=12 && /^sk-[\w-]+$/.test(data.key));
    check(data.key.startsWith('sk-sp-')===(provider==='bailian'));
    check(provider!=='bailian'||data.allowed===true);
    return {key:data.key,policy,model:data[provider+'Model'],allowed:provider==='bailian',
      ...(provider==='openai'?{maxOutputTokens,reasoningEffort}:{})};
  }
  const {clientId,appName}=data;
  check(text(clientId,128) && /^[a-z0-9_-]{6,128}$/i.test(clientId));
  if(provider==='dropbox'){
    check(text(data.refresh));
    return {clientId,refresh:data.refresh};
  }
  check(typeof appName==='string' && /^[\p{Script=Han}a-z0-9 _-]{1,12}$/u.test(appName));
  const base={clientId,appName,sync:data.sync===true};
  if(data.code){
    check(text(data.code,1024) && text(data.clientSecret,256));
    return {...base,...await baiduTokens(clientId,data.clientSecret,{
      grant_type:'authorization_code',code:data.code,redirect_uri:'https://eafjanbmbhkipihmlkfifdaackbjbapc.chromiumapp.org/baidu'
    })};
  }
  check(text(data.token) && Number.isSafeInteger(data.expiresAt) && data.expiresAt>Date.now());
  return {...base,token:data.token,expiresAt:data.expiresAt};
}

export async function manage(sql,user,{provider,revision,data},remove) {
  check(names.includes(provider) && (revision===null || uuid(revision)));
  if(remove) {
    check(uuid(revision));
    const removed=await sql`DELETE FROM yz_credential WHERE owner=${user} AND provider=${provider} AND revision=${revision} RETURNING provider`;
    return removed.length?json({ok:true}):changed();
  }
  const value=await normalize(provider,data);
  const rev=randomUUID(), sealed=seal(user,provider,rev,value);
  // A member can manage only credentials owned by their own authenticated identity.
  const rows=revision?
    await sql`UPDATE yz_credential SET sealed=${sealed},revision=${rev},updated_at=now(),refreshing_until=NULL
      WHERE owner=${user} AND provider=${provider} AND revision=${revision}
      RETURNING revision`:
    await sql`INSERT INTO yz_credential(owner,provider,revision,sealed)
      SELECT ${user}::uuid,${provider},${rev}::uuid,${sealed}
      ON CONFLICT DO NOTHING RETURNING revision`;
  return rows.length?json({ok:true}):changed();
}

export async function getGrant(sql,user,{provider,revision}) {
  check(names.includes(provider) && uuid(revision));
  const [row]=await sql`SELECT provider,revision,sealed FROM yz_credential
    WHERE owner=${user} AND provider=${provider} AND revision=${revision}`;
  if(!row)return null;
  const grant=unseal(user,row);
  if(provider==='dropbox'){
    const persist=async update=>{
      const sealed=seal(user,provider,revision,{...grant,...update});
      const result=await sql`UPDATE yz_credential SET sealed=${sealed} WHERE owner=${user}
        AND provider='dropbox' AND revision=${revision} RETURNING revision`;
      if(!result.length)throw Error('Stale Dropbox binding');
    };
    return {...grant,persist};
  }
  if(provider!=='baidu' || !grant.refresh || grant.expiresAt>Date.now()+300000)return grant;
  // A rotating refresh token may only be spent by one worker.
  const [lock]=await sql`UPDATE yz_credential SET refreshing_until=now()+interval '45 seconds'
    WHERE owner=${user} AND provider='baidu' AND revision=${revision} AND sealed=${row.sealed}
    AND (refreshing_until IS NULL OR refreshing_until<now()) RETURNING revision`;
  if(!lock)return null;
  const next={...grant,...await baiduTokens(grant.clientId,grant.clientSecret,{grant_type:'refresh_token',refresh_token:grant.refresh})};
  const sealed=seal(user,provider,revision,next);
  const [updated]=await sql`UPDATE yz_credential SET sealed=${sealed},refreshing_until=NULL
    WHERE owner=${user} AND provider='baidu' AND revision=${revision} AND sealed=${row.sealed} RETURNING revision`;
  return updated?next:null;
}

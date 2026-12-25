import {routes,legacy} from './routes.js';
import {publicKey,channel} from './release-key.js';
export const extensionId='eafjanbmbhkipihmlkfifdaackbjbapc';
export const endpoint=legacy+'/api/updates';
export const host='app.yezhai.updater';
export function rank(v){
  if(typeof v!=='string'||!/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(v))return 0;
  const parts=v.split('.').map(Number);
  return parts.some(n=>n>65535)?0:parts.reduce((a,b)=>a*65536+b,0);
}
function bytes(s){return Uint8Array.from(atob(s),c=>c.charCodeAt(0))}
const encode=s=>new TextEncoder().encode(s);
export async function verifyHeader({header,signature}){
  const key=await crypto.subtle.importKey('spki',bytes(publicKey),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if(typeof header!=='string'||header.length>2048||typeof signature!=='string'||signature.length!==88||
      !await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,bytes(signature),encode(header)))
    throw Error('更新签名校验失败');
  const data=JSON.parse(header);
  if(!rank(data.version)||data.protocol!==1||data.id!==extensionId||typeof data.notes!=='string'||data.notes.length>240)throw Error('发布信息无效');
  return data;
}
// Only retry reads. A lost POST response may already have published a release.
const delays=[400,800,1600,2400,3600,4800];
const transient=new Set([408,500,502,503,504]);
export async function releaseRequest(query='',options={}){
  const read=(options.method??'GET').toUpperCase()==='GET';
  const deadline=Date.now()+25000;
  let message='连接更新服务失败，请检查网络或代理后重试。';
  for(let attempt=0;;attempt++){
    options.signal?.throwIfAborted();
    const remaining=deadline-Date.now();
    if(remaining<=0)break;
    // Publication and its readback must always use the authoritative channel.
    const hosts=read && globalThis.chrome?.runtime?.id===extensionId?routes():[legacy];
    const url=hosts[attempt%hosts.length]+'/api/updates';
    const timer=AbortSignal.timeout(read?Math.min(query?8000:4500,remaining):remaining);
    const signal=options.signal?AbortSignal.any([options.signal,timer]):timer;
    let response;
    try{
      response=await fetch(url+query,{cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
        ...options,signal,headers:{'X-Yezhai-Channel':channel,...options.headers}});
      if(response.ok)return await response.json();
    }catch(e){
      if(!read||options.signal?.aborted||!(e instanceof TypeError||e.name==='TimeoutError'))throw e;
      message=e.name==='TimeoutError'?'更新服务响应超时。':'连接更新服务失败，请检查网络或代理后重试。';
      response=null;
    }
    if(response){
      if(response.status===409)throw Error('版本已变更，请重新检查更新');
      message='更新服务暂不可用（HTTP '+response.status+'）。';
      if(!read||!transient.has(response.status)||response.headers.has('Retry-After'))throw Error(message);
      await response.body?.cancel().catch(()=>{});
    }
    if(attempt>=delays.length||Date.now()+delays[attempt]>=deadline)break;
    await new Promise(resolve=>setTimeout(resolve,delays[attempt]));
  }
  throw Error(message);
}
export async function fetchPart(envelope,part){
  const data=await verifyHeader(envelope);
  const result=await releaseRequest('?part='+part+'&version='+data.version);
  const zip=part==='zip';
  const buffer=zip?bytes(result.zip):encode(result.files);
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),x=>x.toString(16).padStart(2,'0')).join('');
  if(digest!==(zip?data.zipDigest:data.digest))throw Error('安装包校验失败');
  return zip?buffer:result.files;
}

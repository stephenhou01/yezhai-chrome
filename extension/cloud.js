import {cloudRoute,forgetRoute,site,routes} from './routes.js';
import {base64} from './vault.js';
import {pending,record} from './store.js';

export const origin=site;
export let sessionExpired=false;
export const expiredMessage='登录已失效，云同步已暂停。请重新登录。';
let panelToken;
export function watchLogin(token){panelToken=token}
const encode=b=>base64(b).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');

export async function request(token,action,input={},{timeout=30000,signal,stream=false,loginRoute}={}) {
  if(sessionExpired && token===panelToken && action!=='logout')
    throw new DOMException(expiredMessage,'AuthorizationError');
  const headers={'Content-Type':'application/json'};
  if(token) headers.Authorization='Bearer '+token;
  const body=JSON.stringify(input);
  if(new Blob([body]).size>4150000)throw Error('内容过大，请缩小截图或减少上下文。');
  signal?.throwIfAborted();
  const target=loginRoute || await cloudRoute();
  signal?.throwIfAborted();
  if(!routes().includes(target))throw Error('线路已切换，请重新登录。');
  const abort=new AbortController();
  const timer=AbortSignal.timeout(timeout);
  const cancel=()=>abort.abort();
  if(signal?.aborted)cancel();
  signal?.addEventListener('abort',cancel,{once:true});
  timer.addEventListener('abort',cancel,{once:true});
  let res;
  try{res=await fetch(target+'/api/cloud/'+action,{
    headers,method:'POST',body,cache:'no-store',redirect:'error',
    credentials:'omit',referrerPolicy:'no-referrer',signal:abort.signal
  })}catch(e){
    if(!signal?.aborted)forgetRoute();
    throw e;
  }
  if(res.status>=500)forgetRoute();
  if(action==='exchange'&&!res.ok){
    if([408,504].includes(res.status))throw Error('登录超时，请检查网络后重新登录。');
    if(res.status===401)throw Error('本次登录授权已过期或无效，请重新登录。');
    if(res.status===429)throw Error('登录过于频繁，请稍后重试。');
    throw Error('登录服务暂时不可用，请稍后重试。');
  }
  if(res.status===401){
    // Only a rejected device session invalidates this panel. A drive 424 is independent.
    if(token && token===panelToken && !sessionExpired && action!=='logout'){
      sessionExpired=true;
      document.dispatchEvent(new Event('login-expired'));
    }
    throw new DOMException('登录已失效，请重新登录。','AuthorizationError');
  }
  if(res.ok && stream)return res;
  const data=await res.json();
  if(res.status===424)throw new DOMException(data.error,'AuthorizationError');
  if(!res.ok) throw Error(data.error||'云同步失败，请稍后重试。');
  return data;
}
export async function login() {
  const verifier=encode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge=encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
  const state=crypto.randomUUID(), redirect=chrome.identity.getRedirectURL('yezhai');
  const loginRoute=await cloudRoute(true);
  let result;
  try{
    result=new URL(await chrome.identity.launchWebAuthFlow({
      url:loginRoute+'/?'+new URLSearchParams({state,challenge}),interactive:true
    }));
  }catch(e){
    if(/timed? ?out|超时/i.test(e.message))throw Error('登录超时，请重新登录。');
    if(/closed|cancel|did not approve|关闭|取消/i.test(e.message))throw Error('已取消登录。');
    throw Error('无法打开登录页，请检查网络后重试。');
  }
  if(result.origin+result.pathname!==redirect || result.searchParams.get('state')!==state ||
    !result.searchParams.get('code'))throw Error('登录校验失败，请重新尝试。');
  try{
    return await request(null,'exchange',{verifier,code:result.searchParams.get('code')},{timeout:20000,loginRoute});
  }catch(e){
    if(['TimeoutError','AbortError'].includes(e.name))throw Error('登录超时，请检查网络后重新登录。');
    if(e instanceof TypeError)throw Error('无法连接登录服务，请检查网络后重试。');
    if(e instanceof SyntaxError)throw Error('登录服务返回异常，请稍后重试。');
    throw e;
  }
}
export async function syncCloud(store,api,push) {
  const state=await store.get('cloudProgress')||{after:0,marks:{}};
  // Before per-clip revisions, the last completed pull is the upper bound for old marks.
  if(!store.notes && !state.revisions){
    state.baseline=state.after;
    state.revisions={};
  }
  let changed=false;
  async function pull(){
    for(;;){
      const page=await api('pull',{after:state.after,...(store.notes?{}:{progress:true})});
      if(!page.items.length&&!page.more&&String(page.after)===String(state.after))break;
      changed=true;
      await store.merge(page.items,true);
      record(state.marks,page.items);
      if(!store.notes)page.items.forEach((item,i)=>{
        state.revisions[item.id]=page.revisions?.[i]??page.after;
      });
      state.after=page.after;
      await store.put('cloudProgress',state);
      if(!page.more)break;
    }
  }
  await pull();
  if(!push)return changed;
  const local=await store.changes(state.tracked);
  const changes=pending(local,state.marks);
  const uploaded=changes.length>0;
  while(changes.length){
    const items=changes.splice(0,20);
    while(items.length>1 && new Blob([JSON.stringify(items)]).size>950000)changes.unshift(items.pop());
    await api('push',{items});
    record(state.marks,items);
    // Neon accepted the change. A drive cannot confirm it until pull supplies its revision.
    if(!store.notes)for(const item of items)state.revisions[item.id]=null;
    await store.put('cloudProgress',state);
  }
  if(!state.tracked){
    state.tracked=true;
    await store.put('cloudProgress',state);
  }
  if(local.length)await store.acknowledge(state.marks);
  if(uploaded)await pull();
  return changed||uploaded;
}

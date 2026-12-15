import {base64} from './vault.js';
import {pending,record} from './store.js';

export const origin='https://yezhai-chrome.vercel.app';
const encode=b=>base64(b).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');

export async function request(token,action,input={},{timeout=30000,signal,stream=false}={}) {
  const headers={'Content-Type':'application/json'};
  if(token) headers.Authorization='Bearer '+token;
  const body=JSON.stringify(input);
  if(new Blob([body]).size>4150000)throw Error('内容过大，请缩小截图或减少上下文。');
  const abort=new AbortController();
  const timer=AbortSignal.timeout(timeout);
  const cancel=()=>abort.abort();
  if(signal?.aborted)cancel();
  signal?.addEventListener('abort',cancel,{once:true});
  timer.addEventListener('abort',cancel,{once:true});
  const res=await fetch(origin+'/api/cloud/'+action,{
    headers,method:'POST',body,cache:'no-store',redirect:'error',
    credentials:'omit',referrerPolicy:'no-referrer',signal:abort.signal
  });
  if(res.status===401)throw new DOMException('登录已失效，请重新登录。','AuthorizationError');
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
  const result=new URL(await chrome.identity.launchWebAuthFlow({
    url:origin+'/?'+new URLSearchParams({state,challenge}),interactive:true
  }));
  if(result.origin+result.pathname!==redirect || result.searchParams.get('state')!==state ||
    !result.searchParams.get('code'))throw Error('登录校验失败，请重新尝试。');
  return request(null,'exchange',{verifier,code:result.searchParams.get('code')});
}
export async function syncCloud(store,api,push) {
  const state=await store.get('cloudProgress')||{after:0,marks:{}};
  async function pull(){
    for(;;){
      const page=await api('pull',{after:state.after});
      await store.merge(page.items);
      record(state.marks,page.items);
      state.after=page.after;
      await store.put('cloudProgress',state);
      if(!page.more)break;
    }
  }
  await pull();
  if(!push)return;
  const changes=pending(await store.rows(),state.marks);
  if(!changes.length)return;
  while(changes.length){
    const items=changes.splice(0,20);
    while(items.length>1 && new Blob([JSON.stringify(items)]).size>950000)changes.unshift(items.pop());
    await api('push',{items});
    record(state.marks,items);
    await store.put('cloudProgress',state);
  }
  await pull();
}

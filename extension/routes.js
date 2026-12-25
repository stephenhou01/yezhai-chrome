// Stop trusting the leased address before the instance expires (Jan 28 Beijing time).
export const primary='https://47.90.248.228';
export const site='https://dtask.com';
export const legacy='https://yezhai-chrome.vercel.app';
export function routes(now=Date.now()){
  return now<Date.parse('2027-01-27T00:00:00+08:00')?[primary,site,legacy]:[site,legacy];
}

let cached, pending;
export function forgetRoute(){cached=null}
export async function cloudRoute(refresh=false){
  if(!refresh && cached && cached.until>Date.now() && routes().includes(cached.url))return cached.url;
  if(pending)return pending;
  pending=probe();
  try{return await pending}finally{pending=null}
}
async function probe(){
  for(const url of routes()){
    try{
      const r=await fetch(url+'/api/auth/get-session',{credentials:'omit',redirect:'error',
        referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(4000)});
      if(r.ok && (await r.json())===null && routes().includes(url)){
        cached={url,until:Date.now()+300000};
        return url;
      }
    }catch{}
  }
  throw new TypeError('无法连接登录服务，请检查网络后重试。');
}

// Only ship with a billing-enabled backend on every supported route.
export function drivePass(session,request){
 const query=async()=>{
   if(!session)return {active:false,guest:true};
   const pass=await request(session.token,'drive-pass');
   if(typeof pass?.active!=='boolean')throw Error('暂时无法核验网盘权限，请稍后重试。');
   return pass;
 };
 async function requireWrite(){
   const pass=await query();
   if(pass.guest)throw Error('请先登录页摘，再使用个人网盘备份。');
   if(!pass.active)throw Error('请在同步设置开通个人网盘备份。');
 }
 async function purchase(){
   if(!session)throw Error('请先登录页摘。');
   const pass=await query();
   if(pass.active)return pass;
   if(pass.currency!=='USD'||pass.price!==299)throw Error('价格已变化，请刷新后重试。');
   const result=await request(session.token,'drive-checkout');
   if(result.active)return result;
   if(!/^https:\/\/(?:www\.)?creem\.io\/checkout\/prod_4ZGK1MNSmJk8Hm2nhS6C3r\/[\w-]+$/.test(result.url))throw Error('订单暂时不可用，请刷新权益，勿重复付款。');
   await chrome.tabs.create({url:result.url});
   return {pending:true};
 }
 return {query,requireWrite,purchase};
}
export function showPass(session,request){
 const box=document.getElementById('drivePass');
 if(!box)return;
 const pass=drivePass(session,request),buy=box.querySelector('#buyPass'),refresh=box.querySelector('#checkPass'),label=box.querySelector('span');
 box.cleanupPass?.();
 let current=true;
 const refreshOnFocus=()=>{if(!refresh.disabled&&!box.closest('[hidden]'))render(pass.query)};
 window.addEventListener('focus',refreshOnFocus);
 box.cleanupPass=()=>{current=false;window.removeEventListener('focus',refreshOnFocus)};
 buy.hidden=true;
 label.textContent='正在核对权益…';
 async function render(fn){
   buy.disabled=refresh.disabled=true;
   try{
     const state=await fn();if(!current)return;
     label.textContent=state.guest?'请先登录页摘。':state.pending?'付款后请刷新权益，勿重复付款。':state.trial?'当前可免费体验。':state.legacy?'老用户免费使用 · 百度网盘和 Dropbox':state.active?'已开通 · 百度网盘和 Dropbox':'未开通 · US$2.99 一次买断，需自备网盘应用及权限。';
     buy.hidden=!!(state.active||state.guest||state.pending);
   }catch(e){if(!current)return;label.textContent=e.message;buy.hidden=true}
   finally{if(current)buy.disabled=refresh.disabled=false}
 }
 refresh.onclick=()=>render(pass.query);
 buy.onclick=()=>render(pass.purchase);
 render(pass.query);
}

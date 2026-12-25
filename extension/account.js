import {setupNeonBackup} from './neon-backup.js';
import {$,toast,handle,copy} from './ui.js';
import {login,request,origin,syncCloud,watchLogin,sessionExpired,expiredMessage} from './cloud.js';
import {openStore,pending} from './store.js';
import {unlock,getHeader} from './vault.js';
import {reloadClips} from './library.js';
import {modelPrefs} from './ai.js';
import {connection,notes,recordSync,reportCloud} from './destinations.js';

const channel=new BroadcastChannel('yezhai-session');
channel.onmessage=()=>location.reload();
export const guest=await openStore();
export const session=await guest.read('session');
if(session)watchLogin(session.token);
export const store=session?await openStore(session.id):guest;
const api=(action,data)=>request(session.token,action,data);
const describe=error=>error instanceof TypeError?'网络连接失败，数据已保留在本机。':error.message;
async function change(value) {
  await guest.write('session',value);
  if(value)sessionStorage.setItem('syncAfterLogin',value.id);
  channel.postMessage('reload');
  location.reload();
}

export async function setupAccount() {
  const avatar=$('accountButton');
  avatar.title=session?'已登录 · '+session.email:'游客 · 登录与同步';
  avatar.setAttribute('aria-label',avatar.title);
  avatar.classList.toggle('signed',!!session);
  $('accountName').textContent=session?.email||'游客模式';
  $('signIn').hidden=!!session;
  $('signedIn').hidden=!session;
  $('guestHint').hidden=!!session;
  $('manage').href=origin;
  $('migrate').hidden=!!session || !await getHeader() || !!await guest.get('migrated');
  $('migrate').onclick=()=>$('gate').showModal();
  $('gate').onclose=()=>$('unlockForm').reset();
  $('unlockForm').onsubmit=async e=>{
    e.preventDefault();
    $('unlockButton').disabled=true;
    try {
      const old=await unlock($('password').value);
      const items=await old.clips();
      const prefs=await old.read('settings');
      if(!$('gate').open)return;
      await guest.merge(items);
      if(prefs && !await guest.read('settings'))await guest.write('settings',prefs);
      await guest.put('migrated',true);
      location.reload();
    } catch(e){$('gateError').textContent=e.message}
    finally{$('unlockButton').disabled=false}
  };
  const loginButtons=[$('signIn'),$('reauth'),$('loginAgain')];
  $('loginAgain').onclick=$('signIn').onclick=async()=>{
    for(const button of loginButtons)button.disabled=true;
    try {await change(await login())}
    catch(e){handle(e)}
    finally{for(const button of loginButtons)button.disabled=false}
  };
  if(!session)return;
  $('manageTeam').href=origin+'/#team';
  $('manageTeam').hidden=false;
  $('inviteCreate').onclick=async()=>{
    const shares=Object.fromEntries(['bailian','openai','baidu','dropbox'].map(k=>[k,$('share-'+k).checked]));
    $('inviteCreate').disabled=true;
    $('inviteStatus').textContent='';
    $('inviteResult').hidden=true;
    try{
      const {token}=await api('invite',{days:7,uses:1,shares});
      if(!/^[\w-]{43}$/.test(token))throw Error('未收到有效邀请链接。');
      $('inviteUrl').value=origin+'/#invite='+token;
      const labels=[];
      for(const key of Object.keys(shares)){
        const box=$('share-'+key);
        if(shares[key])labels.push(box.parentElement.textContent.trim());
        box.checked=false;
      }
      $('inviteScopes').textContent='已授权 · '+(labels.join('、')||'仅 Neon 空间');
      $('inviteResult').hidden=false;
    }catch(e){$('inviteStatus').textContent=e instanceof TypeError?'无法连接邀请服务，请稍后重试。':e.message}
    finally{$('inviteCreate').disabled=false}
  };
  $('inviteUrl').onfocus=e=>e.target.select();
  $('inviteCopy').onclick=()=>copy($('inviteUrl').value,$('inviteCopy'));
  $('invitation').onchange=()=>{$('inviteResult').hidden=true};
  setupNeonBackup({store,notes,api,changed:async()=>{
    document.dispatchEvent(new Event('notes-changed'));
    await reloadClips();
    if(stats){stats.local=(await store.clips()).length;render()}
  }});
  const enabled=!!await store.get('cloudEnabled');
  let stats,busy=false;
  const status=$('accountStatus');
  document.addEventListener('prefs-saved',e=>{
    if(stats){stats.config={version:e.detail};render()}
  });
  function render(){
    connection('cloud',session.id,enabled);
    $('toggleCloud').hidden=true;
    $('fetchCloud').hidden=enabled;
    $('getPrefs').disabled=!stats?.config;
    $('accountCount').textContent=stats?`云端 ${stats.count} 条 · 本机 ${stats.local} 条 · 游客 ${stats.guest} 条`:'';
    $('cloudBadge').textContent=sessionExpired?'云同步已暂停，请重新登录':enabled?'已连接页摘云':'页摘云同步已关闭';
    $('cloudBadge').hidden=false;
  }
  async function refresh(){
    const data=await api('status');
    if(data.id!==session.id)throw Error('账号不匹配，请重新登录。');
    $('invitation').hidden=data.role!=='owner';
    if(data.role==='member')$('manageTeam').textContent='查看共享额度与用量 ↗';
    stats={...data,local:(await store.clips()).length,guest:(await guest.clips()).length};
    render();
  }
  async function run(fn,refreshStats=true) {
    if(busy)return;
    busy=true;
    $('syncControls').disabled=true;
    if(!sessionExpired)status.textContent='正在连接页摘云…';
    try {
      const message=await fn();
      if(refreshStats||!stats)await refresh();
      if(!sessionExpired)status.textContent=message;
      return true;
    } catch(e) {
      if(!sessionExpired)status.textContent=describe(e);
      else if(e.name!=='AuthorizationError')handle(e);
    } finally {
      busy=false;
      $('syncControls').disabled=false;
    }
  }
  async function synchronize(push) {
    const changed=await navigator.locks.request('yez-cloud-'+store.owner,async()=>{
      if((await guest.read('session'))?.token!==session.token)throw Error('登录已变更。');
      if(push && !await store.get('cloudEnabled'))throw Error('同步已暂停。');
      const changed=await syncCloud(store,api,push);
      if(push)await recordSync(store);
      return changed;
    });
    if(changed){
      await reloadClips();
      if(push&&stats)await refresh();
    }
    return (push?'已同步':'已取回')+' · '+new Date().toLocaleTimeString('zh-CN');
  }
  function syncAccount(){
    if(sessionExpired||!enabled||busy)return false;
    return run(async()=>{
      reportCloud('clip','busy');
      try{
        const result=await synchronize(true);
        reportCloud('clip','ok');
        return result;
      }catch(error){reportCloud('clip','failed');throw error}
    },false);
  }
  $('reauth').onclick=$('signIn').onclick;
  $('fetchCloud').onclick=()=>run(()=>synchronize(false));
  $('importGuest').onclick=async()=>{
    const items=await guest.clips();
    if(!items.length)return toast('游客库暂无收藏。');
    if(!confirm(`复制 ${items.length} 条游客收藏到 ${session.email}？已开启的同步服务也会收到这些收藏。游客库保持不变。`))return;
    try {
      await store.merge(items);
      await reloadClips();
      if(stats){stats.local=(await store.clips()).length;render()}
      toast('游客收藏已合并。');
    }catch(e){handle(e)}
  };
  $('importGuestNotes').onclick=async()=>{
    const local=await openStore('guest',true);
    try{
      const existing=new Set((await notes.rows()).map(n=>n.id));
      const items=(await local.clips()).filter(n=>!existing.has(n.id));
      if(!items.length)return toast('没有可新增的游客笔记');
      if(!confirm('复制 '+items.length+' 条游客笔记到 '+session.email+'？已开启的同步位置也会收到这些笔记。'))return;
      await notes.merge(items);
      document.dispatchEvent(new Event('notes-changed'));
      toast('已复制游客笔记，原件保留');
    }catch(e){handle(e)}finally{local.close()}
  };
  $('savePrefs').onclick=()=>run(async()=>{
    const prefs=await store.read('settings');
    if(!prefs)throw Error('请先保存 AI 设置。');
    const {version}=await api('config',{prefs:modelPrefs(prefs),version:stats?.config?.version});
    await store.write('settings',{...prefs,prefVersion:version,prefsPending:false});
    document.dispatchEvent(new CustomEvent('prefs-saved',{detail:version}));
    return '已备份模型、输出上限和推理偏好。';
  });
  $('getPrefs').onclick=()=>run(async()=>{
    await refresh();
    if(!stats.config)throw Error('暂无云端设置。');
    if(!confirm('取回模型、输出上限及推理偏好？API Key 保持不变，侧栏将重新加载。'))return '已取消。';
    await store.write('settings',{...await store.read('settings'),...modelPrefs(stats.config.prefs),
      prefVersion:stats.config.version,prefsPending:false});
    location.reload();
  });
  $('signOut').onclick=async()=>{
    const dirty=pending(await store.rows(),(await store.get('cloudProgress'))?.marks).length+
      pending(await notes.rows(),(await notes.get('cloudProgress'))?.marks).length;
    if(!confirm(`退出并切回游客库？${dirty?'有 '+dirty+' 条本地变更未上传。':''}本机账号数据保留，下次登录同一账号可继续使用。`))return;
    await store.put('cloudEnabled',false);
    await store.put('grant-cloud',null);
    try{await api('logout')}catch{alert('云端会话未确认撤销，请联网后到账号中心撤销设备。')}
    await change(null);
  };
  render();
  const last=await store.get('lastSync');
  if(last){
    const message='上次同步 · '+new Date(last).toLocaleTimeString('zh-CN');
    status.textContent=message;
    $('cloudReport').textContent=message;
  }
  function showExpired(){
    document.body.classList.add('loginExpired');
    $('loginAlert').hidden=$('reauth').hidden=false;
    status.textContent=expiredMessage;
    for(const id of ['sync','syncAll','noteSync','syncChatsNow','fetchCloud','baiduRun']){
      $(id).disabled=true;
      $(id).title=expiredMessage;
    }
    render();
    reportCloud('clip','failed');
    document.dispatchEvent(new Event('clip-progress'));
  }
  document.addEventListener('login-expired',showExpired);
  if(sessionExpired)showExpired();
  function refreshAccount(){
    const previous=status.textContent;
    return run(async()=>previous);
  }
  return {syncAccount,refresh:refreshAccount};
}

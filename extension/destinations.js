import {scheduleDue,setupSchedule} from './sync-schedule.js';
import {$,handle,toast,element} from './ui.js';
import {openStore} from './store.js';
import {syncCloud,request,sessionExpired,expiredMessage} from './cloud.js';
import {syncDrive} from './drives.js';
  import {drivePass,showPass} from './drive-pass.js';

export let notes;
const providers=['cloud','dropbox','baidu'];
const names={cloud:'页摘云',dropbox:'Dropbox',baidu:'百度网盘'};
const bindings={};
let vault,session,guest,dropboxKey,verifySource;
const pausedDrives=new Set();
const sharedDrives=new Set();
export const signedIn=()=>!!session;
const selected={};
const check=p=>$('clip-'+p);
const changing=new Set();
let feedbackTimer,visibleTip;
function showSyncChange(p,on){
  const status=$('syncFeedback');
  const anchor=p==='baidu' && !$('baidu').hidden ? $('baiduSync') : $('syncGrid').closest('table');
  if(status.previousElementSibling!==anchor)anchor.after(status);
  const target=names[p]+' 收藏和记事本';
  const hint=session?'已开启页摘云明文备份'+(sharedDrives.has(p)?'，邀请人可读取':''):bindings[p]?'已开启明文双向同步':'连接后将明文双向同步';
  status.textContent=target+(on?'，'+hint+'。':'同步已关闭，远端副本保留。');
  clearTimeout(feedbackTimer);
  feedbackTimer=setTimeout(()=>{status.textContent=''},10000);
}
function hideTip(){
  if(visibleTip)visibleTip.hidden=true;
  visibleTip=null;
}
function syncOption(box,p){
  const group=element('span',null,'syncOption');
  const help=element('button','?','syncHelp');
  help.type='button';
  help.setAttribute('aria-label',names[p]+'同步说明');
  const content='收藏、记事本、提醒和删除记录';
  const tip=element('span',`开启并连接后，本库的${content}将与 ${names[p]} 明文双向同步。关闭同步会保留本机和远端副本。`,'syncTip');
  if(session)tip.textContent=p==='cloud'?'每天自动备份已同步的内容。立刻备份可保存本机收藏和记事本，30 天内最多 30 次。备份以明文保留 30 天，不含密钥和配置。一键下载最近的备份，点击页摘云可查看历史。':
    `开启后，${names[p]} 仅接收页摘云中的${content}，以明文备份。关闭后保留旧文件。`+(sharedDrives.has(p)?'邀请人可读取备份。':'');
  tip.id=box.id+'-tip';
  tip.setAttribute('role','tooltip');
  tip.hidden=true;
  for(const control of [box,help])control.setAttribute('aria-describedby',tip.id);
  const show=()=>{
    hideTip();
    visibleTip=tip;
    tip.hidden=false;
    tip.classList.remove('below');
    if(tip.getBoundingClientRect().top<$('settings').getBoundingClientRect().top)tip.classList.add('below');
  };
  help.onmouseenter=help.onfocus=help.onclick=show;
  help.onmouseleave=help.onblur=()=>{if(visibleTip===tip)hideTip()};
  group.append(box,help,tip);
  return group;
}
export const enabled=(type,p)=>!!selected[type+'-'+p];
const update=(type,p,on)=>{
  selected[type+'-'+p]=!!on;
  syncBox(p);
  if(type==='clip')document.dispatchEvent(new Event('clip-progress'));
  const active=providers.filter(key=>enabled('note',key)&&bindings[key]).map(key=>names[key]);
  document.dispatchEvent(new Event('sync-targets'));
  $('noteTargets').textContent=active.length?active.join(' · '):'仅本机';
  $('noteSync').disabled=sessionExpired||!active.length;
};
const reconnect=new Set();
let connectionsUnavailable=false;
export function clipTargets(){
  const targets=[];
  for(const provider of providers){
    const binding=bindings[provider];
    if(reconnect.has(provider)||(provider==='cloud'&&session&&!enabled('clip',provider)))
      targets.push({provider,label:names[provider]+'（需重新授权）'});
    else if(binding&&enabled('clip',provider))targets.push({provider,binding,label:names[provider]});
  }
  if(connectionsUnavailable)targets.push({label:'网盘设置待确认，请刷新侧栏'});
  return targets;
}
function syncBox(p){
  const box=check(p),clip=enabled('clip',p),note=enabled('note',p);
  const partial=!!bindings[p] && clip!==note && p!=='cloud'&&!pausedDrives.has(p);
  box.disabled=!bindings[p]||p==='cloud'||pausedDrives.has(p)||changing.has(p);
  if(changing.has(p))return;
  box.indeterminate=partial;
  box.checked=!!bindings[p]&&clip&&note;
  const legacy=$(p+'Partial');
  legacy.hidden=!partial;
  if(partial)legacy.firstChild.textContent=(clip?'仅收藏':'仅记事本')+' · 勾选后同步两项';
  legacy.lastChild.disabled=changing.has(p);
}
export function connection(p,binding,sync,expired=false){
  if(expired && (p!=='dropbox'||enabled('clip',p)||reconnect.has(p)))reconnect.add(p);
  else reconnect.delete(p);
  bindings[p]=binding;
  if(session&&p==='dropbox'){
    const key=binding?'clip-dropbox:'+binding:null;
    if(dropboxKey!==key){
      dropboxKey=key;
      update('clip',p,false);
    }
  }
  if(p!=='dropbox')update('clip',p,sync);
  update('note',p,binding && selected['grant-'+p]===binding);
  if(pausedDrives.has(p)){
    update('clip',p,false);
    $(p+'Link').textContent='待确认';
    return;
  }
  $(p+'Link').textContent=p==='cloud'&&sessionExpired?'重新登录':sharedDrives.has(p)?'邀请人':binding?'已连接':p==='cloud'?'登录':'去授权';
}
export async function resetGuestDropbox(binding){
  await vault.commitDrive('dropbox',binding,false);
  selected['grant-dropbox']=null;
  update('clip','dropbox',false);
  update('note','dropbox',false);
}
let baiduChange;
export function registerBaiduChange(fn){baiduChange=fn}
export async function setDrive(p,on){
  const binding=bindings[p];
  if(check(p).disabled||!binding)return;
  changing.add(p);
  syncBox(p);
  try{
    if(session)await verifySource();
    if(on)await drivePass(session,request).requireWrite();
    if(p==='baidu')await baiduChange(on,binding);
    else await vault.commitDrive(p,binding,on);
    if(binding!==bindings[p])return;
    selected['grant-'+p]=on?binding:null;
    update('clip',p,on);
    update('note',p,on);
    showSyncChange(p,on);
    if(p==='baidu')document.dispatchEvent(new Event('baidu-options'));
  }catch(err){handle(err)}
  finally{
    changing.delete(p);
    syncBox(p);
    if(!changing.size&&syncAfterChange)syncAll();
  }
}
let requestSync,syncAfterChange=false;
export function syncAll(){
  if(sessionExpired){toast(expiredMessage);return false}
  syncAfterChange=changing.size>0;
  if(!syncAfterChange)requestSync?.(true);
}
export function scheduleSync(account,dropbox,baidu,refreshClips,chatHistory){
  const channel=new BroadcastChannel('yezhai-sync-'+vault.owner);
  let timer,active=false,manualQueued=false,initial=true,revision=0,retryAfter=0;
  const available=()=>!!session||providers.some(p=>enabled('clip',p)||enabled('note',p));
  const display=setupSchedule(vault,()=>{
    channel.postMessage('schedule');
    arm().catch(handle);
    toast('定时同步设置已保存');
  },handle);
  async function read(){
    const [plan,last]=await Promise.all([vault.get('syncSchedule'),vault.get('lastSyncCheck')]);
    return {plan,due:scheduleDue(plan,last,Date.now())};
  }
  async function arm(){
    const generation=++revision;
    clearTimeout(timer);
    const {plan,due}=await read();
    if(generation!==revision)return;
    display(plan,due,sessionExpired,available());
    if(active||sessionExpired||due===null||!available()||!navigator.onLine)return;
    timer=setTimeout(()=>requestSync(),Math.max(0,Math.min(Math.max(due,retryAfter)-Date.now(),3600000)));
  }
  const update=()=>arm().catch(handle);
  channel.onmessage=({data})=>{
    update();
    if(data!=='complete')return;
    refreshClips().catch(handle);
    notifyNotes();
    document.dispatchEvent(new Event('sync-complete'));
  };
  requestSync=async(manual=false)=>{
    if(sessionExpired)return;
    if(active){if(manual)manualQueued=true;return}
    active=true;
    clearTimeout(timer);
    try{
      // Re-read inside the shared lock so another window can claim the same deadline only once.
      await navigator.locks.request('yezhai-cycle-'+vault.owner,async()=>{
        if(sessionExpired||!available())return;
        const {due}=await read();
        if(!manual&&(due===null||Date.now()<due)){
          if(initial&&account)await account.refresh();
          return;
        }
        if(session)await verifySource();
        if(!navigator.onLine){
          if(manual)toast('当前离线，数据已保存在本机');
          return;
        }
        await vault.put('lastSyncCheck',Date.now());
        channel.postMessage('checked');
        if(account){
          const [clipsOK,notesOK]=await Promise.all([account.syncAccount(),cloudNotes(),chatHistory.sync()]);
          if(sessionExpired||!clipsOK||!notesOK)return;
        }
        await Promise.all([dropbox(),baidu()]);
        channel.postMessage('complete');
      });
    }catch(error){
      retryAfter=Date.now()+60000;
      if(manual)toast(error.message||'同步未完成，数据已保存在本机。');
    }finally{
      active=false;
      initial=false;
      if(manualQueued){manualQueued=false;requestSync(true)}
      else update();
    }
  };
  for(const event of ['online','offline','pageshow'])window.addEventListener(event,update);
  for(const event of ['login-expired','visibilitychange','sync-targets'])document.addEventListener(event,update);
  const afterLogin=sessionStorage.getItem('syncAfterLogin')===vault.owner;
  sessionStorage.removeItem('syncAfterLogin');
  update();
  requestSync(afterLogin);
}
export async function prepareSync(local,login,anonymous,drives,config){
  connectionsUnavailable=!!config.connectionsUnavailable;
  verifySource=config.verifySource;
  for(const p of config.pausedDrives||[])pausedDrives.add(p);
  vault=local;session=login;guest=anonymous;
  showPass(session,request);
  notes=await openStore(local.owner,true);
  dropboxKey='clip-dropbox';
  if(session){
    names.cloud='页摘云（Neon）';
    if(!await local.get('cloudEnabled'))await local.put('cloudEnabled',true);
    if(await local.get('grant-cloud')!==session.id)await local.put('grant-cloud',session.id);
    for(const [key,drive] of Object.entries(drives))if(drive?.shared)sharedDrives.add(key);
    const account=drives.dropbox?.account;
    dropboxKey=account?'clip-dropbox:'+account:null;
    // Legacy consent was device-wide. Preserve it only for the drive that received a backup.
    if(account&&!drives.dropbox.shared&&await vault.get('clip-dropbox')===true){
      if(await vault.get('neon:dropbox:'+account+':clips')&&await vault.get(dropboxKey)==null)
        await vault.put(dropboxKey,true);
      await vault.put('clip-dropbox',false);
    }
    const section=$('destinations');
    section.querySelector('h2').textContent='同步与备份';
    section.querySelector('p').textContent='收藏和记事本先存本机。登录后同步一次，之后按下方设置同步。';
    section.querySelector('p:last-child').textContent='备份为明文，网盘持有人可读取。关闭会保留旧文件。备份选择按账号和设备保存。';
  }
  const feedback=element('p');
  feedback.id='syncFeedback';
  feedback.setAttribute('role','status');
  $('syncGrid').closest('table').after(feedback);
  document.addEventListener('keydown',e=>{if(e.key==='Escape')hideTip()});
  for(const p of providers){
    const row=element('tr'),name=element('td'),report=element('small');
    if(p==='cloud'&&session){
      const toggle=element('button',names[p]);
      toggle.id='backupToggle';
      toggle.title='查看历史备份与恢复';
      name.append(toggle);
    }else name.textContent=names[p];
    report.id=p+'Report';
    name.append(report);
    row.append(name);
    const box=element('input'),cell=element('td');
    box.type='checkbox';box.id='clip-'+p;
    box.setAttribute('aria-label',names[p]+'同步收藏和记事本');
    box.onchange=()=>setDrive(p,box.checked);
    cell.append(syncOption(box,p));row.append(cell);
    const partial=element('div',null,'partialSync'),stop=element('button','关闭');
    partial.id=p+'Partial';
    partial.hidden=true;
    stop.onclick=()=>setDrive(p,false);
    partial.append(element('span'),stop);
    name.append(partial);
    const button=element('button'),link=element('td');
    button.id=p+'Link';
    link.append(button);row.append(link);
    $('syncGrid').append(row);
  }
  update('clip','dropbox',drives.dropbox&&dropboxKey?((await vault.get(dropboxKey))??!session):false);
  for(const p of providers){
    selected['grant-'+p]=await vault.get('grant-'+p);
    $(p+'Link').onclick=()=>p==='cloud'?(sessionExpired?$('reauth'):session?$('accountTab'):$('signIn')).click():$(p==='dropbox'?'cloudTab':'baiduTab').click();
  }
  connection('cloud',session?.id,!!session && await local.get('cloudEnabled'));
  connection('dropbox',drives.dropbox?.account);
  connection('baidu',drives.baidu?.binding,drives.baidu?.sync);
  $('noteSync').onclick=$('syncAll').onclick=()=>{
    if(syncAll()===false)return;
    toast('已请求同步已开启的内容');
  };
  $('noteSettings').onclick=$('librarySettings').onclick=()=>{
    document.dispatchEvent(new Event('open-account'));
    $('destinations').scrollIntoView({block:'start'});
  };
}
const cloudState={};
export function reportCloud(type,state){
  if(sessionExpired)return syncStatus('cloud',expiredMessage,true);
  cloudState[type]=state;
  const states=Object.values(cloudState);
  if(states.includes('failed'))syncStatus('cloud','部分内容未同步，请检查网络和登录状态。',true);
  else if(states.includes('busy'))syncStatus('cloud','同步中…');
  else if(cloudState.clip==='ok'&&cloudState.note==='ok')syncStatus('cloud','已同步 · '+new Date().toLocaleTimeString('zh-CN'));
}
export async function recordSync(store,key='lastSync'){
  await store.put(key,Date.now());
  document.dispatchEvent(new Event('sync-complete'));
}
export function syncStatus(p,text,error=false){
  const status=$(p+'Report');
  status.textContent=text;
  status.dataset.state=error?'error':'';
}
function notifyNotes(){
  document.dispatchEvent(new Event('notes-changed'));
}
async function cloudNotes(){
  if(!session || !enabled('note','cloud'))return false;
  reportCloud('note','busy');
  try{
    await navigator.locks.request('yz-notes-'+session.id,async()=>{
      const call=async(action,body)=>{
        if((await guest.read('session'))?.token!==session.token || await vault.get('grant-cloud')!==session.id)throw Error('记事本同步已暂停。');
        return request(session.token,'notes-'+action,body);
      };
      if(await syncCloud(notes,call,true))notifyNotes();
      await recordSync(notes);
    });
    reportCloud('note','ok');
    return true;
  }catch{reportCloud('note','failed');return false}
}
async function verifyLogin(){
  await verifySource();
}
export async function snapshotSource(){
  await drivePass(session,request).requireWrite();
  if(!session)return vault;
  const clips=[];
  let after=0;
  for(;;){
    await verifyLogin();
    const page=await request(session.token,'pull',{after});
    clips.push(...page.items.filter(item=>!item.deleted));
    if(!page.more)return {clips:async()=>clips};
    after=page.after;
  }
}
async function backupNeon(provider,connect,binding,isNote){
  const key='neon:'+provider+':'+binding+':'+(isNote?'notes':'clips');
  let after=await vault.get(key)||0;
  const target=(await (isNote?notes:vault).get('cloudProgress'))?.after||0;
  if(BigInt(after)>=BigInt(target))return;
  const remote=await connect();
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(session.id));
  const scope=Array.from(new Uint8Array(digest).slice(0,12),b=>b.toString(16).padStart(2,'0')).join('');
  const prefix=(isNote?'yez-notes-v1-':'yez-v2-')+scope+'-';
  const format=isNote?'yezhai-notes-v1':'yezhai-sync-v2';
  for(;;){
    await verifyLogin();
    if(isNote&&await vault.get('grant-'+provider)!==binding)return;
    if(!isNote&&provider==='dropbox'&&(dropboxKey!=='clip-dropbox:'+binding||!await vault.get(dropboxKey)))return;
    if(!isNote&&provider==='baidu'&&remote.mirror&&!(await vault.get('drive:'+binding))?.sync)return;
    if(remote.mirror){
      const receipt=await remote.mirror(isNote);
      if(!isNote && receipt.after!=null)await vault.put(key,receipt.after);
      // Shared note mirrors acknowledge the complete stream but return no cursor.
      if(!receipt.more){
        if(isNote)await vault.put(key,target);
        return;
      }
      continue;
    }
    const page=await request(session.token,isNote?'notes-pull':'pull',{after});
    if(page.items.length){
      await verifyLogin();
      await remote.write(prefix+crypto.randomUUID()+'.json',{format,scope,items:page.items});
      await vault.put(key,page.after);
    }
    if(!page.more)return;
    after=page.after;
  }
}
export async function syncSelected(provider,connect,binding,clips){
  if(clips||enabled('note',provider))await drivePass(session,request).requireWrite();
  let remote;
  const drive=()=>remote??=connect();
  if(session){
    if(clips)await backupNeon(provider,drive,binding,false);
    if(enabled('note',provider))await backupNeon(provider,drive,binding,true);
    return false;
  }
  let changed=false,failed,completed=false;
  if(clips && (provider!=='dropbox'||await vault.get('clip-dropbox')!==false)){
    try{changed=await syncDrive(vault,await drive(),provider+'-'+binding);completed=true}
    catch(e){failed=e}
  }
  if(enabled('note',provider) && binding && await vault.get('grant-'+provider)===binding){
    if(await syncDrive(notes,await drive(),provider+'-'+binding)){
      notifyNotes();
    }
    completed=true;
  }
  if(failed)throw failed;
  if(completed)await recordSync(vault,'lastDriveSync');
  return changed;
}

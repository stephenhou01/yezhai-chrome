import {$,handle,toast,element} from './ui.js';
import {openStore} from './store.js';
import {syncCloud,request} from './cloud.js';
import {syncDrive} from './drives.js';

export let notes;
const providers=['cloud','dropbox','baidu'];
const names={cloud:'页摘云',dropbox:'Dropbox',baidu:'百度网盘'};
const bindings={};
let vault,session,guest;
const selected={};
const check=(type,p)=>$(type+'-'+p);
export const enabled=(type,p)=>!!selected[type+'-'+p];
const update=(type,p,on)=>{
  selected[type+'-'+p]=!!on;
  check(type,p).checked=!!on;
  const active=providers.filter(key=>enabled('note',key)&&bindings[key]).map(key=>names[key]);
  $('noteTargets').textContent=active.length?active.join(' · '):'仅本机';
  $('noteSync').disabled=!active.length;
};
export function connection(p,binding,sync){
  bindings[p]=binding;
  check('note',p).disabled=!binding;
  if(p!=='dropbox'){
    check('clip',p).disabled=!binding;
    update('clip',p,sync);
  }
  update('note',p,binding && selected['grant-'+p]===binding);
  $(p+'Link').textContent=binding?'已连接':p==='cloud'?'登录':'去授权';
}
export async function prepareSync(local,login,anonymous,drives){
  vault=local;session=login;guest=anonymous;
  notes=await openStore(local.owner,true);
  for(const p of providers){
    const row=element('tr'),name=element('td',names[p]),report=element('small');
    report.id=p+'Report';
    name.append(report);
    row.append(name);
    for(const [type,label] of [['clip','收藏'],['note','便签']]){
      const box=element('input'),cell=element('td');
      box.type='checkbox';box.id=type+'-'+p;
      box.setAttribute('aria-label',names[p]+'同步'+label);
      cell.append(box);row.append(cell);
    }
    const button=element('button'),link=element('td');
    button.id=p+'Link';
    link.append(button);row.append(link);
    $('syncGrid').append(row);
  }
  update('clip','dropbox',(await vault.get('clip-dropbox'))!==false);
  for(const p of providers){
    selected['grant-'+p]=await vault.get('grant-'+p);
    check('note',p).onchange=async e=>{
      const on=e.target.checked;
      if(on&&!confirm('将此库便签与'+names[p]+'双向合并？内容为明文，关闭同步仍会保留远端文件。')){
        e.target.checked=false;return;
      }
      const value=on?bindings[p]:null;
      try{
        await vault.put('grant-'+p,value);
        selected['grant-'+p]=value;
        update('note',p,on);
        if(on)triggerNotes();
        else if(p==='cloud')syncStatus(p,'');
      }catch(err){e.target.checked=!on;handle(err)}
    };
    $(p+'Link').onclick=()=>p==='cloud'?(session?$('accountTab'):$('signIn')).click():$(p==='dropbox'?'cloudTab':'baiduTab').click();
  }
  connection('cloud',session?.id,!!session && await local.get('cloudEnabled'));
  connection('dropbox',drives.dropbox?.account);
  connection('baidu',drives.baidu?.binding,drives.baidu?.sync);
  for(const p of ['cloud','baidu']){
    check('clip',p).onchange=e=>{
      e.target.checked=enabled('clip',p);
      const button=$(p==='cloud'?'toggleCloud':'baiduSync');
      if(button.matches(':disabled'))return toast('正在连接，请稍后再试。');
      button.click();
    };
  }
  check('clip','dropbox').onchange=async e=>{
    const on=e.target.checked;
    if(on && !confirm('连接 Dropbox 后，以明文双向同步本库收藏和删除记录？')){e.target.checked=false;return}
    try{
      await vault.put('clip-dropbox',on);
      update('clip','dropbox',on);
      document.dispatchEvent(new Event('drive-sync'));
    }catch(err){e.target.checked=!on;handle(err)}
  };
  $('noteSync').onclick=()=>{triggerNotes();toast('已请求同步，点击同步位置查看进度')};
  $('syncAll').onclick=()=>{
    document.dispatchEvent(new Event('cloud-sync'));
    triggerNotes();
  };
  $('noteSettings').onclick=$('librarySettings').onclick=()=>{
    $('accountButton').click();
    $('destinations').scrollIntoView({block:'start'});
  };
  window.addEventListener('online',cloudNotes);
  setInterval(cloudNotes,300000);
}
export function syncStatus(p,text,error=false){
  const status=$(p+'Report');
  status.textContent=text;
  status.dataset.state=error?'error':'';
}
export function triggerNotes(){
  cloudNotes();
  document.dispatchEvent(new Event('drive-sync'));
}
function notifyNotes(){
  document.dispatchEvent(new Event('notes-changed'));
}
let busy=false,again=false;
export async function cloudNotes(){
  if(!session || !enabled('note','cloud'))return;
  if(busy){again=true;return}
  busy=true;
  syncStatus('cloud','正在同步便签…');
  try{
    await navigator.locks.request('yz-notes-'+session.id,async()=>{
      const call=async(action,body)=>{
        if((await guest.read('session'))?.token!==session.token || await vault.get('grant-cloud')!==session.id)throw Error('便签同步已暂停。');
        return request(session.token,'notes-'+action,body);
      };
      await syncCloud(notes,call,true);
    });
    syncStatus('cloud','便签已同步 · '+new Date().toLocaleTimeString('zh-CN'));
  }catch(e){syncStatus('cloud','便签同步失败，请检查网络和登录状态。',true)}
  finally{busy=false;notifyNotes();if(again){again=false;cloudNotes()}}
}
export async function syncSelected(provider,remote,binding,clips){
  let changed=false,failed;
  if(clips && (provider!=='dropbox'||await vault.get('clip-dropbox')!==false)){
    try{changed=await syncDrive(vault,remote,provider+'-'+binding)}
    catch(e){failed=e}
  }
  if(enabled('note',provider) && binding && await vault.get('grant-'+provider)===binding){
    if(await syncDrive(notes,remote,provider+'-'+binding)){
      notifyNotes();
      cloudNotes();
    }
  }
  if(failed)throw failed;
  return changed;
}

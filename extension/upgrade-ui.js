import {releaseRequest,fetchPart,verifyHeader,rank} from './release.js';

const $=id=>document.getElementById(id);
const version=chrome.runtime.getManifest().version;
const send=(action,expected)=>chrome.runtime.sendMessage({type:'update',action,version:expected});
let current;
$('currentVersion').textContent='当前版本 '+version;
function render(info){
  current=info && rank(info.version)>rank(version)?info:null;
  $('upgradeBanner').hidden=!current;
  if(!current)return;
  $('upgradeTitle').textContent='页摘 '+info.version+' 可用';
  $('upgradeNotes').textContent=info.notes;
  $('upgradeNow').textContent=info.ready?'立即升级':'重新检测助手';
  $('manualZip').hidden=info.ready;
  $('upgradeHelp').textContent=info.ready?'点击后自动备份、安装并重新加载。请先保存当前对话。':'未连接本机助手。请先修复绑定，再重新检测。';
  $('upgradeLater').hidden=false;
}
function showStatus(ready){
  $('updateSchedule').textContent='每天自动检查更新 · '+(ready?'更新助手已连接，点击升级后自动安装':'未连接更新助手，暂时无法自动安装');
}
for(const button of document.querySelectorAll('[data-view="settings"],#accountButton')){
  button.addEventListener('click',()=>send('helper').then(({ready})=>{
    showStatus(ready);
    if(current&&!$('upgradeNow').disabled)render({...current,ready});
  }).catch(()=>showStatus(false)));
}
async function check(){
  $('checkVersion').disabled=true;
  $('versionResult').textContent='正在检查更新，连接中断时会自动重试…';
  try{
    const result=await send('check');
    if(result.error)throw Error(result.error);
    render(result.info);
    showStatus(result.ready);
    $('versionResult').textContent=current?'新版本已就绪。':'已是最新版本。';
  }catch(e){
    const {checkedAt}=await chrome.storage.local.get('checkedAt').catch(()=>({}));
    const last=Number.isFinite(checkedAt)?' 上次成功检查：'+new Date(checkedAt).toLocaleString('zh-CN'):'';
    $('versionResult').textContent=e.message+last;
  }
  finally{$('checkVersion').disabled=false}
}
$('upgradeLater').onclick=()=>{$('upgradeBanner').hidden=true};
$('upgradeNow').onclick=async()=>{
  const info=current;
  if(!info)return;
  if(!info.ready){
    $('upgradeNow').disabled=true;
    try{await check()}finally{$('upgradeNow').disabled=false}
    return;
  }
  $('upgradeNow').disabled=true;
  $('upgradeLater').hidden=true;
  $('upgradeNow').textContent='升级中…';
  try{
    const result=await send('apply',info.version);
    if(!result?.applied)throw Error(result?.error||'请重新打开侧栏确认版本。');
    $('upgradeHelp').textContent='已完成安装，正在重新加载…';
  }catch(e){
    $('upgradeNow').disabled=false;
    const state=await send('state').catch(()=>null);
    render(state?state.info:info);
    $('upgradeHelp').textContent=e.message;
  }
};
$('manualZip').onclick=async()=>{
  const info=current;
  if(!info||info.ready)return;
  $('manualZip').disabled=true;
  try{
    const envelope=await releaseRequest();
    const data=await verifyHeader(envelope);
    if(data.version!==info.version)throw Error('版本已变化，请重新检查。');
    const bytes=await fetchPart(envelope,'zip');
    const a=document.createElement('a');
    a.download='Yezhai-Chrome-'+data.version+'.zip';
    a.href=URL.createObjectURL(new Blob([bytes],{type:'application/zip'}));
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    $('upgradeHelp').textContent='已下载。请解压、替换原插件文件并在扩展程序页重新加载。';
  }catch(e){$('upgradeHelp').textContent=e.message}
  finally{$('manualZip').disabled=false}
};
$('checkVersion').onclick=check;
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local' && changes.updateInfo && !$('upgradeNow').disabled)render(changes.updateInfo.newValue);
});
if(location.hash==='#upgrade')check();
else send('state').then(({info})=>render(info)).catch(()=>{});

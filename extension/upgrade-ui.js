import {releaseRequest,fetchPart,verifyHeader,rank} from './release.js';
import {instructions,publicStatus} from './installer.js';

const $=id=>document.getElementById(id);
const version=chrome.runtime.getManifest().version;
const send=(action,expected)=>chrome.runtime.sendMessage({type:'update',action,version:expected});
let current,busy=false,generation=0,dismissed;
$('currentVersion').textContent='当前版本 '+version;

function render(result){
  const info=result.info;
  const mode=publicStatus(result,info);
  current=info&&rank(info.version)>rank(version)?{...info,...mode}:null;
  $('updateSchedule').textContent='每天自动检查更新 · '+instructions(mode);
  $('windowsHelp').hidden=mode.os!=='win'||mode.ready;
  $('upgradeBanner').hidden=!current||current.version===dismissed;
  if(!current)return;
  $('upgradeTitle').textContent='页摘 '+current.version+' 可用';
  $('upgradeNotes').textContent='当前版本 '+version+' · '+current.notes;
  $('upgradeHelp').textContent=instructions(mode)+(mode.ready?'':' 请先备份，勿卸载旧版。');
  $('upgradeNow').hidden=false;
  $('upgradeNow').textContent=mode.ready?'立即升级':mode.status==='version_mismatch'?'查看操作步骤':'下载新版 ZIP';
  $('probeAgain').hidden=!['host_unreachable','receipt_unavailable','receipt_invalid','probe_rejected','apply_failed'].includes(mode.status);
  $('upgradeSteps').hidden=mode.ready;
  $('reloadHelp').hidden=mode.status!=='version_mismatch';
  $('upgradeSteps').querySelector('ol').hidden=mode.status==='version_mismatch';
  $('upgradeSteps').querySelector('summary').textContent=mode.status==='version_mismatch'?'重新加载步骤':'手动升级步骤';
  $('upgradeLater').hidden=false;
}
function lock(value){
  busy=value;
  for(const id of ['upgradeNow','checkVersion','probeAgain','upgradeLater'])$(id).disabled=value;
}
async function refresh(){
  if(busy)return;
  const seq=++generation;
  const result=await send('state').catch(()=>null);
  if(seq===generation)render(result&&!result.error?result:{status:'unknown',info:current});
}
for(const button of document.querySelectorAll('[data-view="settings"],#accountButton')){
  button.addEventListener('click',refresh);
}
async function check(){
  if(busy)return;
  generation++;
  lock(true);
  dismissed=null;
  $('versionResult').textContent='正在检查更新，连接中断时会自动重试…';
  try{
    const result=await send('check');
    if(result.error)throw Error(result.error);
    render(result);
    $('checkVersion').textContent='检查更新';
    $('versionResult').textContent=current?'发现新版本 '+current.version+'。':'已是最新版本。';
  }catch(e){
    const {checkedAt}=await chrome.storage.local.get('checkedAt').catch(()=>({}));
    const last=Number.isFinite(checkedAt)?' 上次成功检查：'+new Date(checkedAt).toLocaleString('zh-CN'):'';
    $('versionResult').textContent=e.message+last;
    $('checkVersion').textContent='重试检查';
    render({status:'unknown',info:null});
  }finally{lock(false)}
}
async function download(info){
  const envelope=await releaseRequest();
  const data=await verifyHeader(envelope);
  if(data.version!==info.version||rank(data.version)<=rank(version))throw Error('版本已变化，请重新检查。');
  const bytes=await fetchPart(envelope,'zip');
  const a=document.createElement('a');
  a.download='Yezhai-Chrome-'+data.version+'.zip';
  a.href=URL.createObjectURL(new Blob([bytes],{type:'application/zip'}));
  try{a.click()}finally{setTimeout(()=>URL.revokeObjectURL(a.href),30000)}
}
$('upgradeLater').onclick=()=>{dismissed=current?.version;$('upgradeBanner').hidden=true};
$('upgradeNow').onclick=async()=>{
  const info=current;
  if(!info||busy||$('upgradeNow').hidden)return;
  if(info.status==='version_mismatch'){
    $('upgradeSteps').open=true;
    $('upgradeSteps').scrollIntoView({block:'nearest'});
    return;
  }
  generation++;
  lock(true);
  $('upgradeNow').textContent=info.ready?'升级中…':'校验中…';
  try{
    if(info.ready){
      const result=await send('apply',info.version);
      if(!result?.applied)throw Error(result?.error||'请重新打开侧栏确认版本。');
      $('upgradeHelp').textContent='已完成安装，正在重新加载…';
      return;
    }
    await download(info);
    $('upgradeSteps').open=true;
    $('upgradeNow').textContent='再次下载 ZIP';
    $('upgradeHelp').textContent='已请求下载校验通过的 ZIP。下载完成后请按下方步骤升级，勿卸载旧版。';
  }catch(e){
    const state=await send('state').catch(()=>null);
    if(info.ready&&state?.ready){
      // A rejected apply must not send the user straight back into the same action.
      render({status:'apply_failed',os:state.os,info:state.info});
    }else render(state&&!state.error?state:{status:'unknown',info});
    $('upgradeHelp').textContent=e.message+(info.ready?' 请确认安装状态后再继续。':'');
    $('versionResult').textContent=e.message;
  }
  lock(false);
};
$('probeAgain').onclick=refresh;
$('checkVersion').onclick=check;
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes.updateInfo)refresh();
});
if(location.hash==='#upgrade')check();
else refresh();

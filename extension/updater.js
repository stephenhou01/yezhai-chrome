import {detectInstaller,publicStatus,instructions} from './installer.js';
import {verifyHeader,releaseRequest,rank,fetchPart,extensionId,host} from './release.js';

const local=chrome.storage.local;
const version=chrome.runtime.getManifest().version;
const alarm='yezhai-update';
const note='yezhai-new-version';
const address=chrome.runtime.getURL('panel.html');
const day=24*60*60*1000;
const retry=60*60*1000;
let pending,applying=false;

async function helper(binding,op,data={}){
  const response=await chrome.runtime.sendNativeMessage(host,{binding,op,version,...data});
  if(!response?.ok)throw Error(response?.error||'更新助手未就绪。');
  return response;
}
async function state(){
  const {updateInfo}=await local.get('updateInfo');
  const latest=updateInfo&&rank(updateInfo.version)>rank(version)?updateInfo:null;
  const mode=publicStatus(await detectInstaller(version),latest);
  const info=latest?{...latest,...mode}:null;
  return {...mode,info};
}
async function badge(value){
  await chrome.action.setBadgeBackgroundColor({color:'#B94719'});
  await chrome.action.setBadgeText({text:value});
}
async function scan(){
  const envelope=await releaseRequest();
  const latest=envelope.empty?null:await verifyHeader(envelope);
  const {notified}=await local.get('notified');
  if(!latest || rank(latest.version)<=rank(version)){
    await local.set({updateInfo:null,checkedAt:Date.now()});
    await badge('');
    await chrome.notifications.clear(note);
    return null;
  }
  const mode=publicStatus(await detectInstaller(version),latest);
  const info={...latest,...mode};
  const {ready}=mode;
  await local.set({updateInfo:info,checkedAt:Date.now()});
  await badge('新');
  if(notified!==latest.version){
    const message=ready?'点击后自动安装并重新加载，请先保存当前对话。':instructions(mode);
    await chrome.notifications.clear(note);
    await chrome.notifications.create(note,{type:'basic',iconUrl:'icon128.png',title:'页摘 '+latest.version+' 可用',
      message,contextMessage:latest.notes.slice(0,90),buttons:[{title:ready?'立即升级':'查看新版'},{title:'稍后'}]})
      .then(()=>local.set({notified:latest.version,notifiedInstall:ready})).catch(()=>{});
  }
  return info;
}
// A single persisted deadline survives service worker restarts and browser sleep.
async function schedule(when){
  await local.set({nextUpdateCheck:when});
  await chrome.alarms.create(alarm,{when});
}
function check(){
  if(!pending)pending=scan().then(async info=>{
    await schedule(Date.now()+day);
    return info;
  },async error=>{
    await schedule(Date.now()+retry);
    throw error;
  }).finally(()=>{pending=null});
  return pending;
}
async function automatic(){
  const {nextUpdateCheck,upgradeTarget,updateInfo}=await local.get(['nextUpdateCheck','upgradeTarget','updateInfo']);
  if(upgradeTarget===version || (updateInfo && rank(updateInfo.version)<=rank(version))){
    await local.remove(['upgradeTarget','updateInfo']);
    await badge('');
    await chrome.notifications.clear(note);
  }
  if(pending)return pending;
  const now=Date.now();
  if(!Number.isFinite(nextUpdateCheck)||nextUpdateCheck<=now||nextUpdateCheck>now+day)return check();
  const existing=await chrome.alarms.get(alarm);
  if(!existing||existing.periodInMinutes||Math.abs(existing.scheduledTime-nextUpdateCheck)>1000)
    await chrome.alarms.create(alarm,{when:nextUpdateCheck});
}
async function update(expected){
  if(applying)throw Error('正在升级，请稍候。');
  applying=true;
  try{
    const envelope=await releaseRequest();
    const latest=await verifyHeader(envelope);
    if(latest.version!==expected || rank(expected)<=rank(version)){
      await check();
      throw Error('发布版本已变化，请查看最新版本后重试。');
    }
    const before=await detectInstaller(version);
    const mode=publicStatus(before,latest);
    if(!mode.ready)throw Error(instructions(mode));
    const files=await fetchPart(envelope,'files');
    // The helper can disconnect or be rebound while the payload is downloading.
    const after=await detectInstaller(version);
    if(!after.binding)throw Error(instructions(after));
    if(after.os!==before.os||after.binding!==before.binding)throw Error('安装目录绑定已变化，已停止升级。请重新检查更新。');
    const result=await helper(after.binding,'apply',{header:envelope.header,signature:envelope.signature,files});
    if(result.version!==expected)throw Error('安装版本未确认，请在扩展程序页检查。');
    try{
      await local.set({upgradeTarget:expected,nextUpdateCheck:Date.now()+day});
      await chrome.notifications.clear(note);
    }finally{setTimeout(()=>chrome.runtime.reload(),120)}
  }catch(e){applying=false;throw e}
}
async function review(){
  await chrome.tabs.create({url:address+'#upgrade'});
}
async function clicked(){
  // A notification originally offering only "view" never grants install consent.
  const {notified,notifiedInstall}=await local.get(['notified','notifiedInstall']);
  const {info:updateInfo}=await state();
  if(!notifiedInstall||!updateInfo?.ready||notified!==updateInfo.version)return review();
  try{await update(updateInfo.version)}
  catch(e){
    await chrome.notifications.create('yezhai-failed',{type:'basic',iconUrl:'icon128.png',title:'页摘未完成升级',message:e.message});
  }
}
const wake=()=>automatic().catch(()=>{});
chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener(wake);
chrome.alarms.onAlarm.addListener(a=>{if(a.name===alarm)wake()});
chrome.notifications.onClicked.addListener(id=>{
  if(id===note)clicked().catch(()=>{});
  if(id==='yezhai-failed')review().catch(()=>{});
});
chrome.notifications.onButtonClicked.addListener((id,index)=>{
  if(id!==note)return;
  if(index===0)clicked().catch(()=>{});
  else chrome.notifications.clear(note);
});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(sender.id!==extensionId || !sender.url || sender.url.split('#')[0]!==address || message?.type!=='update')return;
  (async()=>{
    if(message.action==='apply') {await update(message.version);return {applied:true}}
    if(message.action==='check'){
      const info=await check();
      return {...publicStatus(info||await detectInstaller(version)),info};
    }
    if(message.action==='helper')return publicStatus(await detectInstaller(version));
    wake();
    return state();
  })().then(reply,e=>reply({error:e instanceof TypeError?'连接更新服务失败，请稍后重试。':e.message}));
  return true;
});
wake();

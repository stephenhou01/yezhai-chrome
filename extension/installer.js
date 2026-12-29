import {host} from './release.js';

// The binding is private to the worker. Only the status and platform go to the UI.
const supported=new Set(['mac','win']);
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export async function detectInstaller(version,runtime=chrome.runtime,read=fetch){
  let os;
  try{os=(await runtime.getPlatformInfo()).os}catch{return {status:'unknown'}}
  if(!os)return {status:'unknown'};
  if(!supported.has(os))return {os,status:'manual_platform'};
  let response;
  try{
    response=await read(runtime.getURL('install-id.json'),{cache:'no-store'});
    if(!response.ok)return {os,status:'receipt_unavailable'};
  }catch{return {os,status:'receipt_unavailable'}}
  let binding;
  try{binding=(await response.json())?.binding}catch{return {os,status:'receipt_invalid'}}
  if(typeof binding!=='string'||!uuid.test(binding))return {os,status:'receipt_invalid'};
  let info,timer;
  try{
    info=await Promise.race([
      runtime.sendNativeMessage(host,{binding,op:'probe',version}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('probe timeout')),5000)})
    ]);
  }catch{return {os,status:'host_unreachable'}}
  finally{clearTimeout(timer)}
  if(info?.ok!==true)return {os,status:'probe_rejected'};
  if(info.reloadRequired||info.version!==version||info.installedVersion&&info.installedVersion!==version)
    return {os,status:'version_mismatch'};
  return {os,status:'ready',binding};
}
export function publicStatus({os,status},release){
  // A signed release must keep the Windows bridge for the *following* upgrade.
  if(os==='win' && status==='ready' && release && release.windowsUpdater!==1)
    status='incompatible_release';
  return {os,status,ready:supported.has(os)&&status==='ready'};
}
export function instructions({status,os}){
  const platform=({win:'Windows',mac:'Mac',linux:'Linux',cros:'ChromeOS',android:'Android'})[os]||'当前系统';
  switch(status){
    case 'ready':return platform+' 更新助手已连接。保存对话后点「立即升级」，将自动备份、安装并重新加载。';
    case 'manual_platform':return platform+' 支持自动检查更新，需手动安装。';
    case 'receipt_unavailable':return '尚未绑定 '+platform+' 更新助手。可先绑定，或手动升级。';
    case 'receipt_invalid':return platform+' 绑定文件损坏，请检查安装目录或重新绑定。';
    case 'host_unreachable':return '无法连接 '+platform+' 更新助手。请检查助手注册后重新检测。';
    case 'incompatible_release':return '此版本未声明支持 Windows 更新助手。建议等待兼容版本，手动替换可能中断后续升级。';
    case 'apply_failed':return '自动安装未确认，请检查当前版本和安装目录，必要时联系支持。';
    case 'probe_rejected':return platform+' 更新助手未通过校验。请核对安装目录和本地修改。';
    case 'version_mismatch':return '运行版本与磁盘版本不一致。请先在 chrome://extensions 重新加载页摘，再检查更新。';
    default:return '无法确认自动安装条件，请手动升级。';
  }
}

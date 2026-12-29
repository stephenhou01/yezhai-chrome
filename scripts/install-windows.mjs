import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {extensionId,host,rank,releaseRequest,verifyHeader,fetchPart} from '../extension/release.js';
import {buildWindows} from './build-windows.mjs';

const project=fileURLToPath(new URL('../',import.meta.url));
const origin='chrome-extension://'+extensionId+'/';
const registry='HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\'+host;
const bin='yezhai-update.exe';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const write=(file,obj)=>fs.writeFileSync(file,JSON.stringify(obj,null,2),{flag:'wx'});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

export function chromeRegistration(manifest,commit,query=spawnSync){
  const reg=path.join(process.env.SystemRoot,'System32','reg.exe');
  const options={windowsHide:true,stdio:['ignore','pipe','pipe']};
  const existing=query(reg,['query',registry,'/ve'],options);
  if(existing.error)throw existing.error;
  if(existing.status===0){
    // Never replace a registration pointing at a different installation.
    // /ve ignores /f. Search separately, and ensure it was the default value that matched.
    // Compare raw lines so paths work across Windows console code pages.
    const match=query(reg,['query',registry,'/f',manifest,'/d','/e'],options);
    const value=existing.stdout.toString('latin1').split(/\r?\n/).find(line=>line.includes('REG_SZ'));
    if(match.status!==0||!value||!match.stdout.toString('latin1').split(/\r?\n/).includes(value))
      throw Error('当前用户已有其他助手注册，请先核对注册表和安装目录。');
    return;
  }
  if(commit)execFileSync(reg,['add',registry,'/ve','/t','REG_SZ','/d',manifest],options);
}
function invoke(runtime,caller,message){
  const body=Buffer.from(JSON.stringify(message)),size=Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  const reply=execFileSync(path.join(runtime,bin),[caller],{input:Buffer.concat([size,body]),windowsHide:true,timeout:30000});
  if(reply.length<4||reply.readUInt32LE()!==reply.length-4)throw Error('助手回复不完整，请核对安装状态。');
  const response=JSON.parse(reply.subarray(4));
  if(!response.ok)throw Error(response.error);
  return response;
}
function checkDirectory(folder){
  const relative=path.relative(os.homedir(),folder);
  if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||fs.realpathSync.native(folder).toLowerCase()!==folder.toLowerCase())
    throw Error('仅支持用户主目录内的本地文件夹。');
  for(let dir=folder;dir!==path.dirname(dir);dir=path.dirname(dir)){
    const stat=fs.lstatSync(dir);
    if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('请勿使用目录链接。');
  }
}
export async function installWindows({folder,bundle,runtime,register=chromeRegistration}){
  if(process.platform!=='win32')throw Error('仅适用于 Windows Chrome。');
  const registration=path.join(runtime,host+'.json');
  checkDirectory(path.dirname(runtime));
  if(folder==='--register'){
    checkDirectory(runtime);
    const {binding}=read(path.join(runtime,'config.json'));
    const result=invoke(runtime,origin,{op:'probe',binding,version:'1.0.0'});
    const entry=read(registration);
    if(entry.name!==host||entry.path!==path.join(runtime,bin)||entry.type!=='stdio'||
      JSON.stringify(entry.allowed_origins)!==JSON.stringify([origin]))throw Error('请核对助手注册文件。');
    register(registration,true);
    return result;
  }
  if(!folder)throw Error('请传入 chrome://extensions 显示的页摘安装目录。');
  const target=path.resolve(folder);
  checkDirectory(target);
  if(target.toLowerCase()===path.join(project,'extension').toLowerCase()||fs.existsSync(path.join(target,'.git'))||
     fs.existsSync(path.join(path.dirname(target),'.git'))||fs.existsSync(path.join(target,'install-id.json')))
    throw Error('请选择尚未绑定的安装副本，不能选择源码目录。');
  if(fs.existsSync(runtime))throw Error('助手目录已存在。请核对原绑定，注册丢失时可使用 --register。');
  const installed=read(path.join(target,'manifest.json'));
  const key=read(path.join(project,'extension','manifest.json')).key;
  if(!rank(installed.version)||installed.key!==key||installed.manifest_version!==3)throw Error('安装目录身份或版本无效。');
  const envelope=bundle?read(bundle):await releaseRequest();
  if(envelope.empty)throw Error('更新渠道暂时没有发布包。');
  const latest=await verifyHeader(envelope);
  if(latest.windowsUpdater!==1)throw Error('此发行包尚未支持 Windows 助手，请等待兼容的签名版。');
  if(rank(latest.version)<rank(installed.version))throw Error('不能降级。');
  const files=bundle?envelope.files:await fetchPart(envelope,'files');
  if(typeof files!=='string'||files.length>1700000||sha(files)!==latest.digest)throw Error('更新内容校验失败。');
  register(registration,false);
  const binding=randomUUID();
  const build=fs.mkdtempSync(path.join(os.tmpdir(),'yezhai-build-'));
  const binary=path.join(runtime,bin);
  try {
    const built=buildWindows(build);
    fs.mkdirSync(runtime);
    try {
      fs.copyFileSync(built,binary,fs.constants.COPYFILE_EXCL);
      write(path.join(runtime,'config.json'),{target,binding});
      write(registration,{name:host,description:'Yezhai signed updates',path:binary,type:'stdio',allowed_origins:[origin]});
      const {header,signature}=envelope;
      const result=invoke(runtime,'--setup',{op:'apply',version:installed.version,binding,header,signature,files});
      if(result.version!==latest.version)throw Error('请核对磁盘版本。');
      register(registration,true);
      return {version:result.version,backup:path.join(runtime,'backups',result.backup)};
    }catch(error){
      // Keep everything needed for recovery if a move may have completed.
      const backups=path.join(runtime,'backups');
      if(fs.existsSync(path.join(runtime,'pending.txt'))||(fs.existsSync(backups)&&fs.readdirSync(backups).length))
        throw Error('已保留助手和备份，请核对目录后用 --register 恢复注册。'+error.message);
      for(const file of [binary,registration,path.join(runtime,'config.json'),path.join(runtime,'lock')])
        fs.rmSync(file,{force:true});
      if(fs.existsSync(backups))fs.rmdirSync(backups);
      fs.rmdirSync(runtime);
      throw error;
    }
  }finally{
    for(const name of ['ReleaseKey.cs',bin])fs.rmSync(path.join(build,name),{force:true});
    fs.rmdirSync(build);
  }
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [folder,bundle]=process.argv.slice(2);
  try {
    const result=await installWindows({folder,bundle,runtime:path.join(process.env.LOCALAPPDATA,'YezhaiUpdater')});
    console.log('页摘 '+result.version+' 已绑定。请在 chrome://extensions 重新加载并核对版本。');
    if(result.backup)console.log('旧版程序备份位于 '+result.backup);
  }catch(error){console.error(error.message);process.exitCode=1}
}

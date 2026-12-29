import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {sign,createHash} from 'node:crypto';
import {rank,extensionId,releaseRequest,verifyHeader,fetchPart} from '../extension/release.js';
import {requireUpdateCompatibility} from './check-update-compat.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const source=path.join(root,'extension');
const work=path.join(root,'.build');
const manifestPath=path.join(source,'manifest.json');
const digest=x=>createHash('sha256').update(x).digest('hex');
const keyFile=path.join(os.homedir(),'.config/yezhai-publisher/release.pem');
const args=process.argv.slice(2);
async function publish(release,version,alreadyLive=false){
  if(!alreadyLive){
    console.log('正在发布页摘 '+version);
    const created=await releaseRequest('',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(release)});
    if(created.version!==version)throw Error('云端未确认版本');
  }
  const remote=await releaseRequest();
  if(remote.header!==release.header || remote.signature!==release.signature)throw Error('线上版本未匹配，请查看发布记录。');
  await fetchPart(remote,'files');
  await fetchPart(remote,'zip');
}

// Promote an already tested bundle without rebuilding from a different working tree.
async function publishPacked(){
  const version=args[1];
  if(args.length!==2 || !rank(version))throw Error('请指定已打包的版本号，如 2.4.7');
  const {header,signature,files,zip}=JSON.parse(fs.readFileSync(path.join(work,'release-'+version+'.json')));
  const meta=await verifyHeader({header,signature});
  if(meta.version!==version || digest(files)!==meta.digest || digest(Buffer.from(zip,'base64'))!==meta.zipDigest ||
     JSON.parse(Buffer.from(JSON.parse(files)['manifest.json'],'base64')).version!==version)
    throw Error('签名包版本或内容不一致，已停止发布。');
  if(meta.windowsUpdater!==1)throw Error('签名包未声明 Windows 更新兼容性。');
  requireUpdateCompatibility(files);
  const latest=await releaseRequest();
  const current=latest.empty?null:(await verifyHeader(latest)).version;
  if(current && rank(current)>rank(version))throw Error('线上版本更新，不能降级。');
  if(current===version)console.log('线上已有页摘 '+version+'，只回读校验。');
  await publish({header,signature,files,zip},version,current===version);
  console.log('页摘 '+version+' 已发布并通过回读校验');
}

if(args[0]==='--packed')await publishPacked();
else await buildRelease();

async function buildRelease(){
const pack=args[0]==='--pack';
if(pack)args.shift();
const notes=args.join(' ').trim()||'改进阅读体验和稳定性。';
if(notes.length>240)throw Error('更新说明不能超过 240 个字符');
const manifest=JSON.parse(fs.readFileSync(manifestPath));
const id=digest(Buffer.from(manifest.key,'base64')).slice(0,32).replace(/./g,c=>String.fromCharCode(97+parseInt(c,16)));
if(id!==extensionId||!rank(manifest.version)||manifest.manifest_version!==3)throw Error('插件身份或版本无效');
if(fs.statSync(keyFile).mode & 0o077)throw Error('签名文件仅允许本人读取');
let version=manifest.version;
if(!pack){
  const latest=await releaseRequest();
  if(!latest.empty){
    const v=(await verifyHeader(latest)).version;
    if(rank(v)>rank(version))throw Error('本地版本落后于云端，请先同步源码。');
    if(v===version){
      const [x,y,z]=v.split('.').map(Number);
      version=[x,y,z+1].join('.');
      if(!rank(version))throw Error('请在 manifest.json 中提升次版本。');
    }
  }
}
const stage=fs.mkdtempSync(path.join(os.tmpdir(),'yezhai-'));
try {
  fs.mkdirSync(work,{recursive:true,mode:0o700});
  const files={};
  for(const name of fs.readdirSync(source).sort()){
    if(name!=='manifest.json' && !/^[\w-]{1,64}\.(js|html|css|png)$/.test(name))continue;
    const src=path.join(source,name);
    if(!fs.lstatSync(src).isFile())throw Error('不打包链接或目录');
    if(name.endsWith('.js'))execFileSync(process.execPath,['--check',src]);
    const bytes=name==='manifest.json'?Buffer.from(JSON.stringify({...manifest,version},null,2)+'\n'):fs.readFileSync(src);
    if(/BEGIN [A-Z ]*PRIVATE KEY|postgres(?:ql)?:\/\/|YEZHAI_VAULT_KEY_V1|NEON_AUTH_COOKIE_SECRET/.test(bytes.toString()))throw Error('发现敏感配置，停止打包');
    files[name]=bytes.toString('base64');
    fs.writeFileSync(path.join(stage,name),bytes);
  }
  for(const name of [manifest.background.service_worker,manifest.side_panel.default_path,...Object.values(manifest.icons),'release-key.js','release.js','updater.js']){
    if(!files[name])throw Error('缺少 '+name);
  }
  for(const [file,b64] of Object.entries(files)){
    if(file.endsWith('.js'))for(const m of Buffer.from(b64,'base64').toString().matchAll(/(?:from|import)\s*['"]\.\/([^'"]+)['"]/g)){
      if(!files[m[1]])throw Error('缺少模块 '+m[1]);
    }
  }
  const zipPath=path.join(stage,'build.zip');
  execFileSync('/usr/bin/zip',['-X','-q',zipPath,...Object.keys(files)],{cwd:stage});
  const bytes=fs.readFileSync(zipPath);
  const body=JSON.stringify(files);
  if(body.length>1700000 || bytes.length>1100000)throw Error('安装包超过更新协议大小上限');
  requireUpdateCompatibility(body);
  const header=JSON.stringify({protocol:1,windowsUpdater:1,id,version,notes,digest:digest(body),zipDigest:digest(bytes)});
  const signature=sign('sha256',Buffer.from(header),{key:fs.readFileSync(keyFile),dsaEncoding:'ieee-p1363'}).toString('base64');
  const release={header,signature,files:body,zip:bytes.toString('base64')};
  await verifyHeader(release);
  fs.writeFileSync(path.join(work,'release-'+version+'.json'),JSON.stringify(release));
  fs.writeFileSync(path.join(root,'Yezhai-Chrome-'+version+'.zip'),bytes);
  if(!pack){
    await publish(release,version);
    fs.writeFileSync(manifestPath,Buffer.from(files['manifest.json'],'base64'));
  }
  console.log('页摘 '+version+' 已'+(pack?'本地打包':'发布并通过回读校验'));
} finally {fs.rmSync(stage,{recursive:true,force:true})}
}

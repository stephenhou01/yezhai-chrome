import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {verifyHeader,extensionId,host} from '../extension/release.js';
import {relocate} from './relocate-mac.mjs';

const project=fileURLToPath(new URL('../',import.meta.url));
const [folder,bundle,mode]=process.argv.slice(2);
if(process.platform!=='darwin'||!folder||!bundle)throw Error('用法：node scripts/install-mac.mjs 插件目录 签名包 [--test]');
const target=fs.realpathSync(folder);
const temporary=mode==='--test';
const home=os.homedir();
if(!target.startsWith(home+'/') || target===path.join(project,'extension') || !fs.statSync(target).isDirectory())throw Error('请选择已安装的插件副本，不能覆盖开发目录。');
const base=temporary?path.dirname(target):path.join(home,'Library/Application Support');
const runtime=path.join(base,'YezhaiUpdater');
const hosts=path.join(base,'Google/Chrome/NativeMessagingHosts');
const registration=path.join(hosts,host+'.json');
const binary=path.join(runtime,'yezhai-update');
const binding=randomUUID();
const signed=JSON.parse(fs.readFileSync(bundle));
const meta=await verifyHeader(signed);
const version=JSON.parse(fs.readFileSync(path.join(target,'manifest.json'))).version;
if(fs.existsSync(registration)||fs.existsSync(runtime))throw Error('更新助手已经存在，已停止重复安装。');
if(fs.existsSync(path.join(target,'.git')))throw Error('请勿选择源码目录。');
const config=path.join(runtime,'config.json');
const build=path.join(project,'.build','yezhai-update');
if(!fs.existsSync(build))throw Error('请先运行 npm run build:mac');
fs.mkdirSync(hosts,{recursive:true,mode:0o700});
fs.mkdirSync(runtime,{mode:0o700});
let registered=false;
try {
  fs.copyFileSync(build,binary,fs.constants.COPYFILE_EXCL);
  fs.chmodSync(binary,0o700);
  fs.writeFileSync(config,JSON.stringify({target,binding}),{mode:0o600,flag:'wx'});
  fs.writeFileSync(registration,JSON.stringify({name:host,description:'页摘本机签名更新助手',path:binary,type:'stdio',allowed_origins:['chrome-extension://'+extensionId+'/']},null,2),{flag:'wx',mode:0o600});
  registered=true;
  const input=Buffer.from(JSON.stringify({op:'apply',binding,version,header:signed.header,signature:signed.signature,files:signed.files}));
  const prefix=Buffer.alloc(4);prefix.writeUInt32LE(input.length);
  const reply=execFileSync(binary,['--setup'],{input:Buffer.concat([prefix,input])});
  const result=JSON.parse(reply.subarray(4));
  if(!result.ok)throw Error(result.error);
  if(!temporary && path.dirname(target)===path.join(base,'Google/Chrome/Default/UnpackedExtensions')){
    const artifact=path.join(project,'.build','release-'+meta.version+'.json');
    if(!fs.existsSync(artifact))fs.copyFileSync(bundle,artifact,fs.constants.COPYFILE_EXCL);
    await relocate(base,target);
  }
  console.log(JSON.stringify({version:meta.version,backup:path.join(runtime,'backups',result.backup),registration,target}));
} catch(error) {
  // A swap may have completed even if the process was interrupted before sending its reply.
  const backups=path.join(runtime,'backups');
  if(!fs.existsSync(backups)||!fs.readdirSync(backups).length){
    if(registered)fs.unlinkSync(registration);
    for(const file of [binary,config,path.join(runtime,'lock')])fs.rmSync(file,{force:true});
    if(fs.existsSync(backups))fs.rmdirSync(backups);
    fs.rmdirSync(runtime);
  }
  throw error;
}

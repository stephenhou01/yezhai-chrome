// Repair a moved unpacked installation only after checking every file of its signed release.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {extensionId,host,verifyHeader,rank} from '../extension/release.js';

const project=fileURLToPath(new URL('../',import.meta.url));
const base=path.join(os.homedir(),'Library/Application Support');
const profile=path.join(base,'Google/Chrome/Default');
const runtime=path.join(base,'YezhaiUpdater');
const config=path.join(runtime,'config.json');
const binary=path.join(runtime,'yezhai-update');
const read=file=>JSON.parse(fs.readFileSync(file));
const sha=data=>createHash('sha256').update(data).digest('hex');
const origin='chrome-extension://'+extensionId+'/';
const registration=read(path.join(base,'Google/Chrome/NativeMessagingHosts',host+'.json'));
assert.equal(registration.path,binary);
assert.deepEqual(registration.allowed_origins,[origin]);
assert.equal(sha(fs.readFileSync(binary)),sha(fs.readFileSync(path.join(project,'.build/yezhai-update'))));
const active=read(path.join(profile,'Secure Preferences')).extensions.settings[extensionId];
assert.equal(active.location,4);
const target=fs.realpathSync(path.resolve(profile,'Extensions',active.path));
const prior=read(config);
const managed=target===path.join(runtime,'extension') && prior.target===target;
assert(managed||path.dirname(target)===path.join(profile,'UnpackedExtensions'));
assert(prior.target===target || !fs.existsSync(prior.target),'旧安装目录仍存在，请先核对。');
const {version}=read(path.join(target,'manifest.json'));
assert(rank(version));
const bundle=read(path.join(project,'.build','release-'+version+'.json'));
const meta=await verifyHeader(bundle);
assert.equal(meta.version,version);
assert.equal(meta.digest,sha(bundle.files));
const files=JSON.parse(bundle.files);
const hashes={};
for(const [name,b64] of Object.entries(files)){
  assert(name==='manifest.json'||/^[\w-]+\.(js|html|css|png)$/.test(name));
  const file=path.join(target,name);
  assert(fs.lstatSync(file).isFile());
  hashes[name]=sha(Buffer.from(b64,'base64'));
  assert.equal(sha(fs.readFileSync(file)),hashes[name],name+' 已修改，停止修复');
}
function probe(binding){
  const msg=Buffer.from(JSON.stringify({op:'probe',binding,version}));
  const prefix=Buffer.alloc(4);prefix.writeUInt32LE(msg.length);
  const reply=execFileSync(binary,[origin],{input:Buffer.concat([prefix,msg])});
  const result=JSON.parse(reply.subarray(4));
  assert(result.ok && result.version===version,result.error||'助手验证失败');
}
const receipt=path.join(target,'install-id.json');
if(fs.existsSync(receipt)){
  assert.equal(target,prior.target);
  assert.deepEqual(read(receipt).hashes,hashes);
  probe(read(receipt).binding);
  console.log('绑定正常',version);
}else{
  assert.deepEqual(fs.readdirSync(target).sort(),Object.keys(files).sort());
  const binding=randomUUID();
  const backup=path.join(runtime,'backups',version+'-rebind-'+binding);
  fs.mkdirSync(backup,{mode:0o700});
  fs.copyFileSync(config,path.join(backup,'config.json'));
  fs.cpSync(target,path.join(backup,'extension'),{recursive:true});
  const temp=config+'.'+binding;
  const write=(file,data)=>fs.writeFileSync(file,JSON.stringify(data),{flag:'wx',mode:0o600});
  write(temp,{target,binding});
  write(receipt,{binding,hashes});
  try{
    fs.renameSync(temp,config);
    probe(binding);
  }catch(e){
    fs.copyFileSync(path.join(backup,'config.json'),config);
    fs.unlinkSync(receipt);
    throw e;
  }
  console.log('已备份并重新绑定',version,'文件数',Object.keys(files).length);
}

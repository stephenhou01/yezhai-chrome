// Keep the existing unpacked extension URL, but keep the signed program tree
// alongside its updater. The native app never needs to read Chrome profile data.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {extensionId,verifyHeader,rank} from '../extension/release.js';

const repo=fileURLToPath(new URL('../',import.meta.url));
const hash=b=>createHash('sha256').update(b).digest('hex');
const read=p=>JSON.parse(fs.readFileSync(p));
const swap=(a,b)=>execFileSync('/usr/bin/swift',['-e',
  'import Darwin; if renamex_np(CommandLine.arguments[1],CommandLine.arguments[2],UInt32(RENAME_SWAP)) != 0 { perror("exchange"); exit(1) }',a,b]);
function probe(root,version,binding){
  const data=Buffer.from(JSON.stringify({version,binding,op:'probe'}));
  const len=Buffer.alloc(4);len.writeUInt32LE(data.length);
  const reply=execFileSync(path.join(root,'yezhai-update'),['chrome-extension://'+extensionId+'/'],{input:Buffer.concat([len,data])});
  const result=JSON.parse(reply.subarray(4));
  assert(result.ok && result.version===version,result.error);
}

export async function relocate(base,entry){
  const root=path.join(base,'YezhaiUpdater');
  const config=path.join(root,'config.json');
  const dest=path.join(root,'extension');
  const prior=read(config);
  assert.equal(fs.realpathSync(root),root);
  assert.equal(fs.realpathSync(entry),prior.target);
  assert.equal(hash(fs.readFileSync(path.join(root,'yezhai-update'))),hash(fs.readFileSync(path.join(repo,'.build/yezhai-update'))));
  const version=read(path.join(entry,'manifest.json')).version;
  assert(rank(version));
  const bundle=read(path.join(repo,'.build/release-'+version+'.json'));
  const info=await verifyHeader(bundle);
  assert.equal(info.version,version);
  assert.equal(info.digest,hash(bundle.files));
  const files=JSON.parse(bundle.files);
  function verify(folder){
    const receipt=read(path.join(folder,'install-id.json'));
    assert.equal(receipt.binding,prior.binding);
    assert.deepEqual(fs.readdirSync(folder).sort(),[...Object.keys(files),'install-id.json'].sort());
    for(const [name,b64] of Object.entries(files)){
      assert(name==='manifest.json'||/^[\w-]+\.(js|html|css|png)$/.test(name));
      const filename=path.join(folder,name);
      assert(fs.lstatSync(filename).isFile());
      const expected=hash(Buffer.from(b64,'base64'));
      assert.equal(receipt.hashes[name],expected);
      assert.equal(hash(fs.readFileSync(filename)),expected);
    }
  }
  verify(entry);
  if(prior.target===dest){
    probe(root,version,prior.binding);
    return {version,verified:true};
  }
  assert.equal(prior.target,entry);
  assert(!fs.existsSync(dest));
  const backup=path.join(root,'backups',version+'-relocate-'+randomUUID());
  fs.mkdirSync(backup,{mode:0o700});
  fs.copyFileSync(config,path.join(backup,'config.json'));
  const original=path.join(backup,'original');
  const pending=path.join(backup,'pending.json');
  fs.cpSync(entry,dest,{recursive:true,errorOnExist:true,force:false});
  verify(dest);
  fs.writeFileSync(pending,JSON.stringify({...prior,target:dest}),{mode:0o600,flag:'wx'});
  fs.symlinkSync(dest,original,'dir');
  let moved=false;
  try{
    swap(entry,original);
    moved=true;
    assert.equal(fs.realpathSync(entry),dest);
    fs.renameSync(pending,config);
    verify(entry);
    probe(root,version,prior.binding);
    return {version,files:Object.keys(files).length,backup,verified:true};
  }catch(e){
    if(moved)swap(entry,original);
    fs.copyFileSync(path.join(backup,'config.json'),config);
    if(fs.realpathSync(entry)===entry)fs.renameSync(dest,path.join(backup,'staging'));
    throw e;
  }
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const base=path.join(os.homedir(),'Library/Application Support');
  const profile=path.join(base,'Google/Chrome/Default');
  const active=read(path.join(profile,'Secure Preferences')).extensions.settings[extensionId];
  assert.equal(active.location,4);
  assert.equal(path.dirname(active.path),path.join(profile,'UnpackedExtensions'));
  console.log(await relocate(base,active.path));
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fixture} from './update-fixture.mjs';
import {extensionId,host} from '../extension/release.js';
import {chromeRegistration} from '../scripts/install-windows.mjs';

test('existing Windows registration must match the default value, including non-ASCII paths',
  {skip:process.platform!=='win32'},()=>{
  const manifest='C:\\本机助手\\'+host+'.json';
  const line='    (Default)    REG_SZ    '+manifest;
  const query=match=>(exe,args)=>{
    assert.equal(args[0],'query');
    assert.match(args[1],/^HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\app\.yezhai\.updater$/);
    if(args.includes('/f')){
      assert(!args.includes('/ve'));
      assert(args.includes(manifest)&&args.includes('/e')&&args.includes('/d'));
      return {status:match?0:1,stdout:Buffer.from(match)};
    }
    return {status:0,stdout:Buffer.from(line+'\r\n')};
  };
  chromeRegistration(manifest,false,query(line));
  assert.throws(()=>chromeRegistration(manifest,false,query('')),/其他助手/);
  assert.throws(()=>chromeRegistration(manifest,false,query(line.replace('(Default)','Other'))),/其他助手/);
});

test('Windows host installs, verifies, backs up, recovers, and stays connected across upgrades',
  {skip:process.platform!=='win32'},async t=>{
  const {dir,root,load,release}=fixture(t);
  for(const name of ['scripts/install-windows.mjs','scripts/build-windows.mjs','updater/WindowsHost.cs']){
    fs.mkdirSync(path.dirname(path.join(dir,name)),{recursive:true});
    fs.copyFileSync(path.join(root,name),path.join(dir,name));
  }
  const {installWindows}=await load('scripts/install-windows.mjs');
  const folder=path.join(dir,'页摘 Chrome'),runtime=path.join(dir,'助手');
  const read=file=>JSON.parse(fs.readFileSync(file));
  const manifest=path.join(folder,'manifest.json'),receipt=path.join(folder,'install-id.json');
  const origin='chrome-extension://'+extensionId+'/';
  fs.mkdirSync(folder);
  const original=JSON.parse(release('3.1.3').files);
  for(const [name,bytes] of Object.entries(original))fs.writeFileSync(path.join(folder,name),Buffer.from(bytes,'base64'));
  const bundle=path.join(dir,'fixture.json');
  const registrations=[];
  const register=(entry,commit)=>{if(commit)registrations.push(read(entry))};
  const options={folder,bundle,runtime,register};
  fs.writeFileSync(bundle,JSON.stringify(release('3.1.4',{},{windowsUpdater:undefined})));
  await assert.rejects(installWindows(options),/尚未支持/);
  assert(!fs.existsSync(runtime));
  fs.writeFileSync(bundle,JSON.stringify(release('3.1.4',{},{},true)));
  const first=await installWindows(options);
  assert.equal(first.version,'3.1.4');
  assert.equal(read(path.join(first.backup,'manifest.json')).version,'3.1.3');
  const {binding}=read(receipt);
  const binary=path.join(runtime,'yezhai-update.exe');
  assert.deepEqual(registrations,[{name:host,type:'stdio',description:'Yezhai signed updates',path:binary,allowed_origins:[origin]}]);
  await assert.rejects(installWindows(options),/未绑定/);
  function send(input,caller=origin){
    const output=execFileSync(binary,[caller,'--parent-window=0'],{input,windowsHide:true,timeout:10000});
    assert.equal(output.readUInt32LE(),output.length-4);
    return JSON.parse(output.subarray(4));
  }
  function call(msg={},caller){
    const body=Buffer.from(JSON.stringify({op:'probe',binding,version:'3.1.4',...msg}));
    const prefix=Buffer.alloc(4);
    prefix.writeUInt32LE(body.length);
    return send(Buffer.concat([prefix,body]),caller);
  }
  assert.equal(call().ok,true);
  assert.equal(call({},'chrome-extension://other/').ok,false);
  assert.equal(call({binding:'wrong'}).ok,false);
  assert.equal(send(Buffer.from([255,255,255,127])).ok,false);
  assert.equal(send(Buffer.from([12,0,0,0,32])).ok,false);
  const {zip,...signed}=release('3.1.5',{},{},true);
  const next={op:'apply',...signed};
  for(const bad of [
    {...next,signature:release('3.1.6').signature},{...next,files:next.files+' '},
    release('3.1.4'),release('3.1.3'),release('3.1.5',{},{windowsUpdater:undefined}),
    release('3.1.5',{},{id:'other'}),release('3.1.5',{'manifest.json':'{}'}),
    release('3.1.5',{'../bad.js':'bad'}),release('3.1.5',{'CON.js':'bad'}),release('3.1.5',{'WORKER.js':'bad'})
  ])assert.equal(call({...bad,op:'apply'}).ok,false);
  const worker=path.join(folder,'worker.js'),bytes=fs.readFileSync(worker);
  fs.appendFileSync(worker,' ');
  assert.equal(call().ok,false);
  assert.equal(call(next).ok,false);
  fs.writeFileSync(worker,bytes);
  assert.equal(read(manifest).version,'3.1.4');
  const backups=path.join(runtime,'backups');
  assert.equal(fs.readdirSync(backups).length,1);
  // Simulate loss of power between the two directory moves, then repair registration.
  const interrupted='3.1.4-'+'a'.repeat(32);
  fs.writeFileSync(path.join(runtime,'pending.txt'),interrupted);
  fs.renameSync(folder,path.join(backups,interrupted));
  await installWindows({...options,folder:'--register'});
  assert.equal(registrations.length,2);
  assert.equal(read(manifest).version,'3.1.4');
  const result=call(next);
  assert.equal(result.version,'3.1.5',result.error);
  assert.equal(read(path.join(backups,result.backup,'manifest.json')).version,'3.1.4');
  assert.equal(read(receipt).binding,binding);
  assert.equal(call().reloadRequired,true);
  assert.equal(call(next).ok,false);
  assert.equal(call({version:'3.1.5'}).reloadRequired,false);
  assert.equal(call({...release('3.1.6'),op:'apply',version:'3.1.5'}).version,'3.1.6');
  assert.equal(call({version:'3.1.6'}).ok,true);
  assert.equal(read(receipt).binding,binding);
});

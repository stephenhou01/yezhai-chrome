// Isolate Chrome and its native host. Keep the old worker alive across a disk upgrade.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {extensionId,host,verifyHeader} from '../../extension/release.js';
import {valid} from '../lib/releases.mjs';

const read=file=>JSON.parse(fs.readFileSync(file));
const old='../.build/release-2.4.1.json',prior=read(old);
const release=read('../.build/release-2.4.7.json');
assert(valid(prior) && valid(release));
const version=(await verifyHeader(prior)).version,next=(await verifyHeader(release)).version;
const work=fs.mkdtempSync(path.join(os.homedir(),'Library/Caches/yezhai-reload-'));
const target=path.join(work,'plugin'),profile=path.join(work,'browser');
const origin='chrome-extension://'+extensionId+'/';
const latest={header:release.header,signature:release.signature,files:release.files};
let ctx;
try{
  fs.mkdirSync(target);
  const m=JSON.parse(Buffer.from(JSON.parse(prior.files)['manifest.json'],'base64'));
  fs.writeFileSync(path.join(target,'manifest.json'),JSON.stringify({...m,version:'2.4.0'}));
  const setup=JSON.parse(execFileSync(process.execPath,['../scripts/install-mac.mjs',target,old,'--test']));
  assert(setup.registration.startsWith(work+'/'));
  const bin=read(setup.registration).path;
  assert(bin.startsWith(work+'/'));
  fs.mkdirSync(path.join(profile,'NativeMessagingHosts'),{recursive:true});
  fs.copyFileSync(setup.registration,path.join(profile,'NativeMessagingHosts',host+'.json'));
  const {binding}=read(path.join(target,'install-id.json'));
  function call(op,fields={}){
    const body=Buffer.from(JSON.stringify({binding,op,version,...fields}));
    const prefix=Buffer.alloc(4);prefix.writeUInt32LE(body.length);
    return JSON.parse(execFileSync(bin,[origin],{input:Buffer.concat([prefix,body])}).subarray(4));
  }
  const launch=()=>chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+target,'--load-extension='+target]});
  ctx=await launch();
  if(!process.env.LIVE_RELEASE)await ctx.route('https://yezhai-chrome.vercel.app/api/updates**',route=>{
    const part=new URL(route.request().url()).searchParams.get('part');
    return route.fulfill({json:part?{[part]:release[part]}:{header:release.header,signature:release.signature}});
  });
  const p=await ctx.newPage();p.setDefaultTimeout(13000);
  let downloads=0;
  p.on('download',()=>downloads++);
  const url=origin+'panel.html';
  await p.goto(url);await p.click('#accountButton');
  assert.equal(await p.evaluate(()=>chrome.runtime.getManifest().version),version);
  await p.evaluate(()=>chrome.storage.local.set({keepSetting:42}));
  assert(call('apply',latest).ok);
  const before=fs.readdirSync(path.dirname(setup.backup)).sort();
  if(process.env.TEST_NEW_HELPER){
    await p.click('#checkVersion');
    await p.getByText('重新检测助手',{exact:true}).waitFor();
    console.log('Old helper reports disconnected after disk upgrade.');
    fs.copyFileSync(process.env.TEST_NEW_HELPER,bin+'.new');
    fs.chmodSync(bin+'.new',0o700);
    fs.renameSync(bin+'.new',bin);
  }
  const probe=call('probe');
  assert(probe.ok && probe.version===version && probe.installedVersion===next && probe.reloadRequired);
  assert(!call('probe',{binding:'wrong'}).ok);
  assert(!call('probe',{version:'9.9.9'}).ok);
  assert(!call('apply',{...latest,version:next}).ok);
  assert(!call('apply',{...latest,files:latest.files+' '}).ok);
  assert(!call('apply',{...latest,signature:prior.signature}).ok);
  assert(!call('apply',{header:prior.header,signature:prior.signature,files:prior.files}).ok);
  const css=path.join(target,'panel.css'),original=fs.readFileSync(css);
  fs.appendFileSync(css,' ');
  assert(!call('probe').ok && !call('apply',latest).ok);
  fs.writeFileSync(css,original);
  if(process.env.TEST_NEW_HELPER)await p.click('#upgradeNow');
  else await p.click('#checkVersion');
  await p.getByText('立即升级',{exact:true}).waitFor();
  // A fresh test profile has developer mode off. Assert the worker requests a
  // reload, then relaunch the isolated browser with the same profile.
  const worker=ctx.serviceWorkers().find(w=>w.url().startsWith(origin));
  assert(worker);
  await worker.evaluate(()=>{
    globalThis.reloadRequests=0;
    chrome.runtime.reload=()=>{globalThis.reloadRequests++};
  });
  await p.click('#upgradeNow');
  await p.getByText(/已完成安装/).waitFor();
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.equal(await worker.evaluate(()=>globalThis.reloadRequests),1);
  await ctx.close();
  ctx=await launch();
  const reopened=await ctx.newPage();
  await reopened.goto(url);
  assert.equal(await reopened.evaluate(()=>chrome.runtime.getManifest().version),next);
  await reopened.click('#accountButton');
  await reopened.getByText('更新助手已连接',{exact:false}).waitFor({timeout:7000});
  assert.equal(await reopened.evaluate(async()=>(await chrome.storage.local.get('keepSetting')).keepSetting),42);
  assert.equal(downloads,0);
  assert.deepEqual(fs.readdirSync(path.dirname(setup.backup)).sort(),before);
  console.log('Verified one reload request',version,'->',next,'and settings retained on test relaunch. No reinstall or ZIP.');
}finally{
  await ctx?.close();
  fs.rmSync(work,{recursive:true,force:true});
}

// Isolated Mac development test. Uses two signed bundles and a temporary profile.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {host,extensionId,verifyHeader} from '../../extension/release.js';
import {relocate} from '../../scripts/relocate-mac.mjs';
const work=fs.mkdtempSync(path.join(os.homedir(),'Library/Caches/yezhai-integration-'));
const target=path.join(work,'plugin'),profile=path.join(work,'browser');
const version=JSON.parse(fs.readFileSync('../extension/manifest.json')).version;
const latest=JSON.parse(fs.readFileSync('../.build/release-'+version+'.json'));
const fixture='../.build/release-2.3.0.json';
const oldVersion=(await verifyHeader(JSON.parse(fs.readFileSync(fixture)))).version;
const manifest=JSON.parse(Buffer.from(JSON.parse(latest.files)['manifest.json'],'base64'));
fs.mkdirSync(target);
fs.writeFileSync(path.join(target,'manifest.json'),JSON.stringify({...manifest,version:'1.1.4'}));
const setup=JSON.parse(execFileSync(process.execPath,['../scripts/install-mac.mjs',target,fixture,'--test']));
const binary=JSON.parse(fs.readFileSync(setup.registration)).path;
const origin='chrome-extension://'+extensionId+'/';
const {binding}=JSON.parse(fs.readFileSync(path.join(target,'install-id.json')));
function helper(update={},caller=origin){
  const payload=Buffer.from(JSON.stringify({binding,op:'apply',version:oldVersion,header:latest.header,signature:latest.signature,files:latest.files,...update}));
  const length=Buffer.alloc(4);length.writeUInt32LE(payload.length);
  const reply=execFileSync(binary,[caller],{input:Buffer.concat([length,payload])});
  assert.equal(reply.readUInt32LE(),reply.length-4);
  return JSON.parse(reply.subarray(4));
}
assert(helper({op:'probe'}).ok);
assert(!helper({binding:'wrong'}).ok);
assert(!helper({files:''},'chrome-extension://invalid/').ok);
assert(!helper({header:latest.header+' '}).ok);
assert(!helper({files:latest.files+' '}).ok);
assert.equal(JSON.parse(fs.readFileSync(path.join(target,'manifest.json'))).version,oldVersion);
console.log('Host restrictions and tamper checks passed');
fs.mkdirSync(path.join(profile,'NativeMessagingHosts'),{recursive:true});
const bound=process.env.TEST_UNBOUND!=='1';
if(bound)fs.copyFileSync(setup.registration,path.join(profile,'NativeMessagingHosts',host+'.json'));
const receipt=path.join(target,'install-id.json');
const previous=fs.readFileSync(receipt);
fs.unlinkSync(receipt);
const ctx=await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+target,'--load-extension='+target]});
try{
  const errors=[];
  const page=await ctx.newPage();
  let downloads=0;
  page.on('download',()=>downloads++);
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5500);
  if(process.env.LIVE_RELEASE!=='1')await ctx.route(/^https:\/\/yezhai-chrome\.vercel\.app\/api\/updates/,r=>{

    const part=new URL(r.request().url()).searchParams.get('part');
    return r.fulfill({json:part?{[part]:latest[part]}:{header:latest.header,signature:latest.signature}});
  });
  await page.setViewportSize({width:385,height:810});
  const manager=await ctx.newPage();
  await manager.goto('chrome://extensions/');
  const toggle=manager.locator('#devMode');
  if(await toggle.getAttribute('aria-pressed')!=='true' && !(await toggle.evaluate(el=>el.checked)))await toggle.click();
  await manager.close();
  await page.goto(origin+'panel.html#upgrade');
  await page.waitForSelector('#upgradeBanner');
  assert.equal(await page.innerText('#upgradeNow'),'下载新版');
  if(bound){
    // Simulate repairing a missing receipt while the old extension stays loaded.
    fs.writeFileSync(receipt,previous);
    const migration=await relocate(work,target);
    assert(migration.verified);
    assert.equal(fs.realpathSync(target),path.join(work,'YezhaiUpdater/extension'));
    assert(fs.statSync(path.join(migration.backup,'original/manifest.json')).isFile());
    console.log('Moved signed program tree without changing extension entry');
    await page.click('#accountButton');
    await page.click('#checkVersion');
    await page.getByText('立即升级',{exact:true}).waitFor();
    console.log('Rebinding picked up without a reload');
  }
  const observed=await page.evaluate(async()=>chrome.runtime.sendMessage({type:'update',action:'check'}));
  assert.equal(observed.info?.version,version,observed.error);
  assert.equal(observed.info?.ready,bound);
  const badge=await page.evaluate(()=>chrome.action.getBadgeText({}));
  assert.equal(badge,'新');
  console.log('Update badge verified');
  await page.waitForSelector('#upgradeBanner');
  const ready=await page.locator('#upgradeNow').innerText();
  console.log('Chrome action:',ready);
  assert.equal(ready,bound?'立即升级':'下载新版');
  await page.evaluate(()=>chrome.storage.local.set({keepSetting:42}));
  if(ready==='立即升级'){
    await page.click('#upgradeNow');
    await new Promise(resolve=>setTimeout(resolve,1300));
    const newTab=await ctx.newPage();
    await newTab.goto(origin+'panel.html');
    assert.equal(await newTab.evaluate(()=>chrome.runtime.getManifest().version),version);
    assert.equal(await newTab.evaluate(async()=>(await chrome.storage.local.get('keepSetting')).keepSetting),42);
    assert.equal(downloads,0);
    await newTab.click('#accountButton');
    await newTab.getByText('更新助手已连接',{exact:false}).waitFor();
    await newTab.waitForFunction(async()=>{
      const a=await chrome.alarms.get('yezhai-update');
      return a && !a.periodInMinutes && Math.abs(a.scheduledTime-Date.now()-86400000)<60000;
    });
    console.log('No ZIP, helper connected and next check in 24 hours');
    console.log('Click -> native helper -> Chrome reload, same ID and persisted setting passed');
  }else{
    const download=page.waitForEvent('download');
    await page.click('#upgradeNow');
    const file=await download;
    assert.deepEqual(fs.readFileSync(await file.path()),Buffer.from(latest.zip,'base64'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(target,'manifest.json'))).version,oldVersion);
    console.log('Fallback download verified, installed copy unchanged');
  }
  if(bound){
    assert(!helper({version}).ok);
    assert.equal(JSON.parse(fs.readFileSync(path.join(target,'manifest.json'))).version,version);
    const backups=fs.readdirSync(path.join(work,'YezhaiUpdater/backups'));
    assert(backups.some(n=>n.startsWith(oldVersion+'-')));
    const cold=await chromium.launchPersistentContext(path.join(work,'restart'),{
      headless:true,channel:'chromium',executablePath:process.env.CHROME,
      args:['--disable-extensions-except='+target,'--load-extension='+target]});
    try{
      const reopened=await cold.newPage();
      await reopened.goto(origin+'panel.html');
      assert.equal(await reopened.evaluate(()=>chrome.runtime.getManifest().version),version);
      console.log('Cold launch via the original extension entry passed');
    }finally{await cold.close()}
  }
  assert.deepEqual(errors,[]);
}finally{
  await ctx.close();
  fs.rmSync(work,{recursive:true,force:true});
}

import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const url='chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html';
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
const id=crypto.randomUUID(),errors=[],calls=[];
const sharing={id:'group',shares:{openai:true,baidu:true,dropbox:true},services:[
  {provider:'openai',revision:'test',maxOutputTokens:1024},
  {provider:'baidu',binding:'new-drive',revision:'test'},
  {provider:'dropbox',binding:'new-dbx',revision:'test'}]};
const own=[{provider:'baidu',revision:'my-drive',sync:true,renewable:true},{provider:'dropbox',revision:'my-dbx'}];
try{
  ctx.setDefaultTimeout(5500);
  await ctx.route(/^https?:/,async route=>{
    const req=route.request(),action=req.url().split('/').pop();
    if(action==='updates')return route.fulfill({json:{empty:true}});
    if(!req.url().startsWith('https://yezhai-chrome.vercel.app/api/cloud/')){
      calls.push('unexpected');return route.abort();
    }
    const input=req.postDataJSON();
    if(action==='gateway'){
      calls.push(input.provider+':'+input.op);
      if(input.op==='ask')return route.fulfill({contentType:'application/x-ndjson',body:'{"delta":"ok"}\n{"done":true}\n'});
      return route.fulfill({json:{ok:true}});
    }
    const data={connections:{connections:own,sharing},status:{role:'member',id,count:1},
      pull:{after:'1',more:false,items:input.after==='1'?[]:[{id:crypto.randomUUID(),time:1,question:'test',answer:'sample'}]},
      'notes-pull':{items:[],after:0,more:false}};
    return route.fulfill({json:data[action]||{ok:true}});
  });
  const open=async()=>{
    const p=await ctx.newPage();
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(url);
    await p.click('#accountButton');
    return p;
  };
  const p=await open();
  await p.evaluate(async id=>{
    const {guest}=await import('./account.js'),{openStore}=await import('./store.js');
    const store=await openStore(id);
    await store.put('lastResources','group');
    await store.put('resources:group',{openai:'shared',baidu:'old-drive',dropbox:'old-dbx'});
    await store.put('clip-dropbox',true);
    await store.write('settings',{openaiKey:'sk-local-only-key',policy:'openai',openaiModel:'gpt-5.4'});
    await guest.write('session',{id,token:'fixture',email:'example@example.invalid'});
    store.close();
  },id);
  await p.reload();
  await p.click('#accountButton');
  await p.waitForSelector('#source-openai');
  await p.locator('#accountStatus').getByText(/已同步|上次同步/).waitFor();
  await p.waitForTimeout(300);
  console.log('Backup requests after shared drive replacement',calls);
  {
    assert.deepEqual(calls,[]);
    for(const k of ['baidu','dropbox']){
      assert.match(await p.locator('#source-'+k+' option:checked').textContent(),/变更|确认/);
      assert(await p.isDisabled('#clip-'+k));
      await p.selectOption('#source-'+k,{label:'邀请人'});
    }
    await Promise.all([p.waitForEvent('load'),p.click('#applySources')]);
    await p.waitForSelector('#memberInfo');
    for(const k of ['baidu','dropbox'])assert(!await p.isChecked('#clip-'+k));
  }
  const other=await open();
  await other.waitForSelector('#source-openai');
  await p.selectOption('#source-openai','');
  await Promise.all([p.waitForEvent('load'),p.click('#applySources')]);
  await p.waitForSelector('#memberInfo');
  calls.length=0;
  await other.click('[data-view=chat]');
  await other.fill('#prompt','新问题');
  await other.click('#send');
  await other.waitForSelector('#send:enabled');
  await other.waitForTimeout(300);
  console.log('Stale panel requests after selecting personal OpenAI',calls);
  assert.deepEqual(calls,[]);
  assert.equal(await other.inputValue('#prompt'),'新问题');
  await other.click('#accountButton');
  await other.click('#applySources');
  await other.locator('#memberInfo').getByText(/来源已更改|其他窗口/).waitFor();
  assert.equal(await p.inputValue('#source-openai'),'');
  // Replacing a personal Dropbox connection also requires new consent.
  await p.selectOption('#source-dropbox','');
  await Promise.all([p.waitForEvent('load'),p.click('#applySources')]);
  await p.waitForSelector('#source-dropbox');
  assert(!await p.isChecked('#clip-dropbox'));
  await p.check('#clip-dropbox');
  await p.click('#syncAll');
  await p.locator('#dropboxReport').getByText(/已同步|上次同步/).waitFor();
  assert(calls.includes('dropbox:write'));
  calls.length=0;
  own[1].revision='second-dbx';
  await p.reload();
  await p.click('#accountButton');
  await p.locator('#accountStatus').getByText(/已同步|上次同步/).waitFor();
  assert(!await p.isChecked('#clip-dropbox'));
  assert.deepEqual(calls,[]);
  assert.deepEqual(errors,[]);
  console.log('Shared drive rebinding, explicit consent and stale panels passed');
}finally{await ctx.close()}

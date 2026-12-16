import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const url='chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html';
const id=crypto.randomUUID(),connections=[],calls=[];
const errors=[];
let config,shared=false;
async function computer(run){
  const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
  try{
    const p=await ctx.newPage();
    p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
    p.on('dialog',d=>d.accept());
    p.setDefaultTimeout(5000);
    await p.setViewportSize({width:360,height:820});
    await ctx.route(/^https?:\/\//,async r=>{
      const req=r.request(),action=req.url().split('/').pop();
      if(req.url()==='https://yezhai-chrome.vercel.app/api/updates'){
        assert(!req.headers().authorization);
        return r.fulfill({json:{empty:true}});
      }
      if(!req.url().startsWith('https://yezhai-chrome.vercel.app/api/cloud/')){
        errors.push('unexpected external call');return r.abort();
      }
      const input=req.postDataJSON();
      let json={ok:true};
      if(action==='status') json={count:0,id,config,role:shared?'member':'owner'};
      if(action==='pull'||action==='notes-pull')json={items:[],after:0,more:false};
      if(action==='invite'){
        assert.deepEqual(input,{days:7,uses:1,shares:{bailian:false,openai:true,dropbox:false,baidu:true}});
        json={token:'a'.repeat(43)};
      }
      if(action==='connections') json=shared?{connections:[],sharing:{
        id:'team1',shares:{bailian:false,openai:true,baidu:true,dropbox:false},services:[
          {provider:'openai',model:'gpt-5.4-mini',maxOutputTokens:1024,revision:crypto.randomUUID()},
          {provider:'baidu',binding:'fixed',revision:crypto.randomUUID()}],

      }}:{connections,config};
      if(action==='config'){
        assert(!('openaiKey' in input.prefs));
        config={prefs:input.prefs,version:crypto.randomUUID()};
        json={version:config.version};
      }
      if(action==='host'){
        const {provider,data}=input;
        connections.push({provider,revision:crypto.randomUUID(),model:data[provider+'Model'],allowed:data.allowed,
          mask:data.key?'••••1234':undefined,policy:data.policy,appName:data.appName,clientId:data.clientId,expiresAt:data.expiresAt,sync:data.sync});
      }else if(/private-test/.test(JSON.stringify(input)))errors.push('secret in unrelated request');
      if(action==='gateway'){
        calls.push(input.provider+':'+input.op);
        if(input.op==='ask'&&input.provider==='openai'){
          assert.equal(!!input.delegated,shared);
          assert.equal(input.maxOutputTokens,1024);
          assert.equal(input.reasoningEffort,shared?'auto':'low');
          assert.equal(input.model,'gpt-5.4-mini');
          return r.fulfill({contentType:'application/x-ndjson',body:'{"delta":"部分回答"}\n{"done":true,"info":{"limited":true,"usage":{"input":100,"output":1024,"reasoning":952,"cached":10}}}\n'});
        }
        if(input.op==='ask')return r.fulfill({contentType:'application/x-ndjson',body:'{"delta":"云端回答"}\n{"done":true}\n'});
        if(input.op==='models')return r.fulfill({json:{models:['gpt-5.4-mini','other']}});
        json={files:[],message:'连接正常'};
      }
      return r.fulfill({json});
    });
    await p.goto(url);
    await p.evaluate(async id=>{
      const {guest}=await import('./account.js');
      await guest.write('session',{id,token:'fixture',email:'reader@example.invalid'});
    },id);
    await p.reload();
    await p.click('#accountButton');
    await p.waitForSelector(shared?'#memberInfo':'#hostList button');
    await run(p);
    assert.deepEqual(errors,[]);
  } finally {await ctx.close()}
}

await computer(async p=>{
  await p.click('#invitation summary');
  assert.equal(await p.locator('#invitation input[type=checkbox]').count(),4);
  assert.equal(await p.locator('#invitation input:checked').count(),0);
  await p.check('#share-openai');
  await p.check('#share-baidu');
  await p.click('#inviteCreate');
  await p.waitForSelector('#inviteUrl');
  assert.equal(await p.locator('#invitation input:checked').count(),0);
  assert.match(await p.innerText('#inviteScopes'),/OpenAI API Key、百度网盘/);
  assert((await p.inputValue('#inviteUrl')).endsWith('#invite='+'a'.repeat(43)));
  await p.evaluate(async()=>{
    const {guest}=await import('./account.js');
    await guest.write('settings',{bailianKey:'sk-sp-private-test-1234',openaiKey:'sk-private-test-1234',
      policy:'prefer',allowed:true,bailianModel:'bailian-demo',openaiModel:'openai-demo'});
    await guest.write('dropbox',{clientId:'appkey1',refresh:'private-test-refresh'});
    await guest.write('baidu',{clientId:'appkey2',appName:'备份',sync:true,token:'private-test-baidu',expiresAt:Date.now()+3600000});
  });
  for(let i=0;i<4;i++){
    await p.selectOption('#hostSource','guest');
    await Promise.all([p.waitForEvent('load'),p.locator('.hostRow').nth(i).getByText('托管',{exact:true}).click()]);
    await p.click('#accountButton');
    await p.waitForSelector('#hostList button');
  }
  assert.equal(connections.length,4);
});
calls.length=0;
await computer(async p=>{
  await p.locator('#hostList').scrollIntoViewIfNeeded();
  await p.screenshot({path:'/tmp/yezhai-hosted.png'});
  assert(!await p.evaluate(async()=>{
    const {store}=await import('./account.js');
    return !!(await store.read('settings')||await store.read('baidu')||await store.read('dropbox'));
  }));
  await p.click('#aiTab');
  for(const provider of ['openai','bailian']){
    assert.equal(await p.inputValue('#'+provider+'Model'),provider+'-demo');
    assert.equal(await p.inputValue('#'+provider+'Key'),'');
    await p.click('#'+provider+'Details summary');
    await p.click('#'+provider+'Test');
    await p.locator('#'+provider+'Status').getByText('连接正常').waitFor();
  }
  await p.click('#cloudTab');
  await p.click('#dropboxTest');
  await p.click('#baiduTab');
  await p.click('#baiduTest');
  await p.click('[data-view=chat]');
  await p.fill('#prompt','测试');
  await p.click('#send');
  await p.getByText('云端回答').waitFor();
  assert(!calls.some(op=>op.endsWith(':list')));
  for(const op of ['openai:test','bailian:test','bailian:ask','dropbox:test','baidu:test'])assert(calls.includes(op),op);
  await p.click('#accountButton');
  await p.click('#aiTab');
  await p.click('#fetchModels');
  await p.selectOption('#modelChoice','gpt-5.4-mini');
  await p.selectOption('#policy','openai');
  await p.fill('#maxOutputTokens','1024');
  await p.selectOption('#reasoningEffort','low');
  await p.check('#syncPrefs');
  await p.locator('#saveAI').scrollIntoViewIfNeeded();
  await p.screenshot({path:'/tmp/yezhai-ai-23.png'});
  await p.click('#saveAI');
  await p.waitForSelector('#chat');
  assert.equal(config.prefs.maxOutputTokens,1024);
});
await computer(async p=>{
  await p.click('#aiTab');
  assert.equal(await p.inputValue('#maxOutputTokens'),'1024');
  assert.equal(await p.inputValue('#modelChoice'),'gpt-5.4-mini');
  assert.equal(await p.inputValue('#reasoningEffort'),'low');
  assert.equal(await p.inputValue('#openaiKey'),'');
  await p.click('[data-view=chat]');
  await p.fill('#prompt','摘要');
  await p.click('#send');
  await p.locator('.limitNote').waitFor();
  assert.match(await p.innerText('.usage'),/1124 Token · 约 \$/);
  assert.equal(await p.innerText('.answer'),'部分回答');
  await p.screenshot({path:'/tmp/yezhai-usage-23.png'});
  await p.locator('.answerActions button').first().click();
  await p.locator('.answerActions .saved').waitFor();
  await p.click('[data-view=library]');
  await p.locator('#results summary').first().click();
  await p.waitForSelector('#results details[open] .answer');
  assert.equal(await p.innerText('#results details[open] .answer'),'部分回答');
});
console.log('Three separate Chrome profiles passed',calls);
shared=true;
calls.length=0;
await computer(async p=>{
  assert(!await p.isVisible('#invitation'));
  assert(await p.isVisible('#hostControls'));
  assert(await p.isDisabled('#source-dropbox'));
  for(const key of ['openai','baidu'])await p.locator('#source-'+key).selectOption({index:1});
  await Promise.all([p.waitForEvent('load'),p.click('#applySources')]);
  await p.waitForSelector('#memberInfo');
  assert(await p.isVisible('#cloudTab')&&!await p.isVisible('#baiduTab'));
  assert(!await p.isChecked('#clip-baidu')&&!await p.locator('#clip-baidu').evaluate(el=>el.indeterminate));
  await p.click('[data-view=chat]');
  await p.fill('#prompt','简述');
  await p.click('#send');
  await p.locator('.limitNote').waitFor();
  assert.deepEqual(calls,['openai:ask']);
  assert.match(await p.innerText('#modelHint'),/邀请人/);
  await p.click('#accountButton');
  await p.click('#aiTab');
  assert.equal(await p.inputValue('#openaiKey'),'');
  await p.evaluate(async()=>{
    const {store}=await import('./account.js');
    await store.write('settings',{openaiKey:'sk-test-personal-key',policy:'openai',openaiModel:'gpt-5.4'});
  });
  await p.click('#accountTab');
  await p.selectOption('#source-openai','');
  await Promise.all([p.waitForEvent('load'),p.click('#applySources')]);
  await p.waitForSelector('#memberInfo');
  assert.equal(await p.inputValue('#source-openai'),'');
  assert.equal(await p.inputValue('#source-baidu'),'fixed');
  assert(!await p.isVisible('#baiduTab'));
  await p.click('#aiTab');
  assert.equal(await p.inputValue('#openaiKey'),'sk-test-personal-key');
  await p.click('[data-view=chat]');
  assert.doesNotMatch(await p.innerText('#modelHint'),/邀请人/);
  assert.match(await p.innerText('#modelHint'),/gpt-5.4 /);
  await p.click('#accountButton');
  await p.selectOption('#source-baidu','');
  await Promise.all([p.waitForEvent('load'),p.click('#applySources')]);
  await p.waitForSelector('#baiduTab');
  assert.equal(await p.inputValue('#source-openai'),'');
  assert.deepEqual(calls,['openai:ask']);
});
console.log('Owner invitation and delegated AI with independent personal and shared drive choices passed');

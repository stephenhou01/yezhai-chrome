import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const baseline=process.env.BASELINE==='1';
const model='gpt-6.2-sol';
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
try{
  const p=await ctx.newPage();
  p.setDefaultTimeout(5000);
  const requests=[],errors=[];
  let fail=false,tests=0;
  p.on('pageerror',e=>errors.push(e.message));
  await ctx.route(/^https?:/,async r=>{
    const req=r.request();
    const u=new URL(req.url());
    if(u.pathname==='/api/updates')return r.fulfill({json:{empty:true}});
    if(u.hostname!=='api.openai.com')throw Error('Unexpected service');
    assert.equal(req.headers().authorization,'Bearer sk-test');
    if(u.pathname==='/v1/models/'+model){
      tests++;
      return r.fulfill({json:{id:model}});
    }
    assert.equal(u.pathname,'/v1/responses');
    const body=req.postDataJSON();
    requests.push(body);
    if(fail==='partial')return r.fulfill({contentType:'text/event-stream',body:'data: {"type":"response.output_text.delta","delta":"已收到的正文"}\n\n'});
    if(fail==='quota')return r.fulfill({status:429,json:{error:'test'}});
    if(fail)return r.abort('connectionreset');
    if(body.stream===false)return r.fulfill({json:{status:'completed',output:[{content:[{text:'完整回答'}]}]}});
    return r.fulfill({contentType:'text/event-stream',body:'data: {"type":"response.output_text.delta","delta":"回答成功"}\n\ndata: {"type":"response.completed"}\n\n'});
  });
  await p.setViewportSize({width:480,height:730});
  await p.goto('chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html');
  await p.waitForSelector('#accountButton[title]');
  await p.evaluate(async model=>{
    const {store}=await import('./account.js');
    await store.write('settings',{policy:'openai',openaiKey:'sk-test',openaiModel:model});
  },model);
  await p.reload();
  await p.click('#accountButton');await p.click('#aiTab');
  await p.click('#openaiTest');
  await p.waitForSelector('#openaiStatus[data-state=ok]');
  assert.equal(tests,1);assert.equal(requests.length,0);
  await p.click('[data-view=chat]');
  await p.fill('#prompt','前一轮的问题');
  await p.click('#send');
  await p.getByText('回答成功',{exact:true}).waitFor();
  async function nextQuestion(){
    await p.click('#reset');
    await p.evaluate(async()=>{
      const {id}=await chrome.windows.getCurrent();
      await chrome.storage.session.set({['quote:'+id]:{time:Date.now(),type:'quote',text:'小程序类目'}});
    });
    await p.getByText(baseline?'解释下':'解释概念',{exact:true}).click();
    await p.click('#send');
  }
  await nextQuestion();
  await p.getByText('回答成功',{exact:true}).waitFor();
  const body=requests[1];
  assert.equal(body.model,model);assert.equal(body.input.length,1);
  assert.match(body.input[0].content[0].text,/解释.*[\s\S]*小程序类目/);
  fail=true;
  await nextQuestion();
  await p.waitForSelector('#messages .error');
  assert.deepEqual(requests[2],body);
  assert.equal(requests.length,3);
  assert.match(await p.inputValue('#prompt'),/解释/);
  console.log('Test, first chat and new chat passed. Forced disconnect:',await p.innerText('#messages .error'));
  if(baseline){
    assert.match(await p.innerText('#messages .error'),/连接未成功，请检查网络。未切换服务/);
  }else{
    assert.match(await p.innerText('#messages .error'),/直连.*未收到/);
    fail=false;
    await p.getByRole('button',{name:/非流式重试/}).click();
    await p.getByText('完整回答',{exact:true}).waitFor();
    assert.deepEqual(requests[3],{...body,stream:false});
    assert.equal(requests.length,4);
    fail='partial';
    await nextQuestion();
    await p.waitForSelector('#messages .error');
    assert.match(await p.innerText('#messages .error'),/未传输完/);
    assert.equal(await p.innerText('#messages .answer'),'已收到的正文');
    await p.screenshot({path:'../.build/chat-partial.png'});
    await p.fill('#prompt','我有别的问题');
    assert.equal(await p.locator('#retryAnswer').count(),0);
    fail='quota';
    await nextQuestion();
    await p.waitForSelector('#messages .error');
    assert.match(await p.innerText('#messages .error'),/429/);
    assert.equal(await p.locator('#retryAnswer').count(),0);
    assert.equal(requests.length,6);
    const result=await p.evaluate(async()=>{
      const {aiAdapter}=await import('./hosted.js');
      const {ask,aiRoute,defaults}=await import('./ai.js');
      const config={...defaults,hosted:{openai:aiAdapter(async()=>new Response('{"delta":"云端正文"}\n'))}};
      let partial='';
      try{
        await ask({config,provider:'openai',question:'解释一下',history:[],onText:t=>partial=t});
      }catch(e){return {partial,route:aiRoute('openai',config),message:e.message}}
    });
    assert.equal(result.route,'页摘托管');
    assert.equal(result.partial,'云端正文');
    assert.match(result.message,/未传输完/);
  }
  assert.deepEqual(errors,[]);
} finally {await ctx.close()}

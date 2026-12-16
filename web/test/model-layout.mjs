import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
try{
  const p=await ctx.newPage(),errors=[];
  p.setDefaultTimeout(5000);
  p.on('pageerror',e=>errors.push(e.message));
  await ctx.route(/^https?:/,r=>r.fulfill({json:{empty:true}}));
  const settings=async()=>{
    await p.click('#accountButton');
    await p.getByRole('button',{name:'模型配置',exact:true}).click();
  };
  const open=provider=>p.locator('#'+provider+'Details').evaluate(el=>el.open);
  const order=()=>p.locator('.modelCard').evaluateAll(els=>els.map(e=>e.dataset.provider));
  await p.setViewportSize({width:455,height:780});
  await p.goto('chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html');
  await p.waitForSelector('#accountButton[title*="游客"]');
  await p.evaluate(async()=>{
    const {store}=await import('./account.js');
    await store.write('settings',{policy:'openai',openaiModel:'gpt-6.2-sol',openaiKey:'sk-placeholder'});
  });
  await p.reload();
  await settings();
  assert.equal(await open('openai'),true);
  assert.equal(await open('bailian'),false);
  await p.selectOption('#modelChoice','');
  await p.fill('#openaiModel','my-custom-model');
  await p.fill('#maxOutputTokens','1234');
  await p.click('#openaiDetails summary');
  await p.getByRole('button',{name:'上移OpenAI'}).click();
  assert.deepEqual(await order(),['openai','bailian']);
  assert.equal(await open('openai'),false);
  assert.equal(await p.innerText('#openaiName'),'my-custom-model');
  assert.equal(await p.inputValue('#policy'),'openai');
  assert.equal(await p.inputValue('#maxOutputTokens'),'1234');
  assert.equal(await p.inputValue('#openaiKey'),'sk-placeholder');
  assert(!(await p.innerText('#modelCards')).includes('sk-placeholder'));
  await p.screenshot({path:'../.build/model-collapsed.png'});
  await p.locator('#bailianDetails summary').press('Enter');
  assert.equal(await open('bailian'),true);
  await p.click('#saveAI');
  await p.waitForSelector('#chat');
  await p.reload();
  await settings();
  assert.deepEqual(await order(),['openai','bailian']);
  assert.equal(await open('openai'),false);
  assert.equal(await open('bailian'),true);
  assert.equal(await p.inputValue('#openaiModel'),'my-custom-model');
  assert.equal(await p.inputValue('#policy'),'openai');
  await p.getByRole('button',{name:'下移OpenAI'}).click();
  assert.deepEqual(await order(),['bailian','openai']);
  await p.click('#openaiDetails summary');
  for(const width of [320,351,385,530]){
    await p.setViewportSize({width,height:800});
    assert(await p.locator('#settings').evaluate(el=>el.scrollWidth<=el.clientWidth),'Overflow at '+width);
    assert(await p.locator('.tabs button').evaluateAll(els=>els.every(el=>el.scrollWidth<=el.clientWidth)),'Tabs at '+width);
  }
  await p.click('#bailianDetails summary');
  await p.setViewportSize({width:375,height:860});
  await p.screenshot({path:'../.build/model-expanded.png'});
  await p.fill('#maxOutputTokens','5');
  await p.click('#openaiDetails summary');
  await p.click('#saveAI');
  assert.equal(await open('openai'),true);
  assert(await p.isVisible('#configure'));
  assert.deepEqual(errors,[]);
  console.log('Model layout: ordering, local state, form values, validation, keyboard and narrow panel passed');
}finally{await ctx.close()}

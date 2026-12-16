import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
const panelURL='chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html';
const errors=[],phrase='夏天的光穿过树叶，落在手中的书页上。';
try{
  ctx.setDefaultTimeout(5000);
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await ctx.route(/^https?:/,r=>{
    const url=new URL(r.request().url());
    if(url.hostname==='reading.example.test')return r.fulfill({contentType:'text/html; charset=UTF-8',
      body:'<!doctype html><title>读书笔记</title><main style="margin:40px;font:18px/1.7 system-ui"><h2>午后阅读</h2><p>'+phrase+'</p><div contenteditable="true">可编辑区域</div><textarea>输入框</textarea><div style="height:100vh"></div></main>'});
    if(url.pathname==='/api/updates')return r.fulfill({json:{empty:true}});
    errors.push(url.pathname);
    return r.abort();
  });
  if(!ctx.serviceWorkers().length)await ctx.waitForEvent('serviceworker');
  const web=await ctx.newPage();
  await web.setViewportSize({width:690,height:315});
  await web.goto('https://reading.example.test/book');
  const popup=web.locator('html > div');
  async function select(){
    await web.locator('p').click({clickCount:3});
    await popup.waitFor();
    assert.equal(await popup.count(),1);
    return popup.boundingBox();
  }
  // Neither the toolbar nor an extension page has been opened at this point.
  await select();
  await web.screenshot({path:'../.build/quick-menu.png'});
  await web.keyboard.press('Escape');
  await popup.waitFor({state:'detached'});
  for(const selector of ['[contenteditable]','textarea']){
    await web.locator(selector).click({clickCount:3});
    assert.equal(await popup.count(),0);
  }
  // One visible panel for these tests. A second native panel would also ask
  // for confirmation before replacing its own draft after the first click.
  await ctx.serviceWorkers()[0].evaluate(()=>{chrome.sidePanel.open=async()=>{}});
  const panel=await ctx.newPage();
  await panel.goto(panelURL);
  await panel.waitForSelector('#accountButton[title*="游客"]');
  assert.equal(await panel.inputValue('#prompt'),'');
  const expected=['翻译为英文','解释选中的概念','提炼所选内容的要点'];
  for(const [i,x] of [25,88,154].entries()){
    await panel.fill('#prompt','');
    const box=await select();
    await web.mouse.click(box.x+x,box.y+19);
    await panel.waitForFunction(s=>document.querySelector('#prompt').value.includes(s),expected[i]);
    assert.equal((await panel.innerText('#preview mark')).trim(),'“'+phrase+'”');
    assert.equal(await panel.locator('.answer').count(),0);
  }
  await panel.evaluate(async()=>{
    const {initial}=await import('./commands.js');
    const value=structuredClone(initial);
    value.items[1].name='解释下';
    value.items[1].prompt='自定义提示词';
    value.items[2].name='提炼要点';
    await chrome.storage.local.set({quickCommands:value});
  });
  await panel.reload();
  await panel.click('#accountButton');
  await panel.click('#commandsTab');
  assert.deepEqual(await panel.locator('.commandRow input').evaluateAll(nodes=>nodes.map(n=>n.value)),['翻译','解释概念','摘要']);
  const box=await select();
  await web.mouse.click(box.x+88,box.y+19);
  await panel.waitForFunction(()=>document.querySelector('#prompt').value==='自定义提示词');
  await web.goto('http://reading.example.test/next');
  await web.setViewportSize({width:310,height:370});
  await web.locator('p').click();
  await web.keyboard.press(process.platform==='darwin'?'Meta+a':'Control+a');
  await popup.waitFor();
  const narrow=await popup.boundingBox();
  assert(narrow.x>=0&&narrow.x+narrow.width<=310);
  await web.mouse.wheel(0,100);
  await popup.waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
  console.log('Automatic menu: fresh HTTPS + HTTP, four actions, keyboard, editable fields, dismissal and saved prompts passed');
}finally{await ctx.close()}

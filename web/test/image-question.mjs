import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  viewport:{width:800,height:560},deviceScaleFactor:2,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
try {
  const errors=[],requests=[];
  const site='https://yezhai-chrome.vercel.app/';
  await ctx.route(/^https?:/,r=>{
    if(r.request().url()===site)return r.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8">
      <style>body{margin:0}article{position:absolute;left:60px;top:110px;width:360px;height:160px;
      background:#f4f7f7}button{position:absolute;left:20px;top:30px;width:140px;height:50px;
      background:#11685f;color:white;border:none;font-size:18px}aside{position:absolute;
      right:-40px;bottom:0;width:150px;height:80px;background:#edcfb5}</style>
      <article><button onclick="document.body.dataset.clicked='true'">小程序类目</button></article><aside></aside>`});
    if(r.request().url()==='https://api.openai.com/v1/responses'){
      requests.push(r.request().postDataJSON());
      return r.fulfill({contentType:'text/event-stream',body:'data: {"type":"response.output_text.delta","delta":"收到图片"}\n\ndata: {"type":"response.completed"}\n\n'});
    }
    return r.fulfill({json:{empty:true}});
  });
  const panel=await ctx.newPage();
  panel.setDefaultTimeout(5000);
  panel.on('pageerror',e=>errors.push(e.message));
  await panel.setViewportSize({width:390,height:730});
  await panel.goto('chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html');
  await panel.waitForSelector('#accountButton[title]');
  await panel.evaluate(async()=>{
    const {store}=await import('./account.js');
    await store.write('settings',{policy:'openai',openaiKey:'sk-test',openaiModel:'gpt-5.4'});
  });
  await panel.reload();
  await panel.waitForSelector('#accountButton[title]');
  const draft='这里怎么选？';
  await panel.fill('#prompt',draft);
  async function paste(width,height,bad=false){
    return panel.evaluate(async({width,height,bad})=>{
      const canvas=document.createElement('canvas');
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#11685f';ctx.fillRect(0,0,width,height);
      ctx.fillStyle='white';ctx.font='20px sans-serif';ctx.fillText('小程序类目',20,38);
      const blob=await new Promise(done=>canvas.toBlob(done));
      const dt=new DataTransfer();
      dt.items.add(new File([bad?'not a png':blob],'test.png',{type:'image/png'}));
      dt.setData('text/plain','fallback text');
      return document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
    },{width,height,bad});
  }
  async function preview(name,w,h){
    await panel.waitForFunction(name=>document.querySelector('#sourceName').textContent===name && !document.querySelector('#prompt').disabled,name);
    const size=await panel.locator('#shot').evaluate(async img=>{await img.decode();return [img.naturalWidth,img.naturalHeight]});
    assert.deepEqual(size,[w,h]);
    assert.equal(await panel.inputValue('#prompt'),draft);
  }
  assert(await panel.evaluate(()=>{
    const dt=new DataTransfer();dt.setData('text/plain','plain');
    return document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
  }));
  assert.equal(await paste(240,80),false);
  await preview('粘贴的图片',240,80);
  assert.equal(requests.length,0);
  await panel.screenshot({path:'../.build/paste-preview.png',scale:'css'});
  const pasted=await panel.getAttribute('#shot','src');
  await paste(50,50,true);
  await panel.getByText(/无法读取图片/).waitFor();
  assert.equal(await panel.getAttribute('#shot','src'),pasted);
  await panel.click('#send');
  await panel.getByText('收到图片').waitFor();
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].input.at(-1).content[1],{type:'input_image',image_url:pasted});
  assert(requests[0].input.at(-1).content[0].text.includes(draft));
  await panel.waitForSelector('#attachment',{state:'hidden'});
  assert(await panel.isHidden('#attachment'));
  await panel.fill('#prompt',draft);
  await paste(4096,1024);
  await preview('粘贴的图片',2048,512);
  const page=await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(site);
  await page.bringToFront();
  // The test opens the panel as an inactive tab. Supply the viewport from Chromium
  // without adding broad host permissions or needing a toolbar activation.
  let captures=0;
  await panel.exposeFunction('testViewport',async()=>{
    captures++;
    return 'data:image/png;base64,'+(await page.screenshot()).toString('base64');
  });
  await panel.evaluate(()=>{chrome.tabs.captureVisibleTab=()=>window.testViewport()});
  async function start(){
    await panel.evaluate(()=>document.querySelector('.tools [data-source=shot]').click());
    await page.waitForFunction(()=>document.documentElement.lastElementChild.tagName==='DIV');
  }
  await start();
  await page.mouse.move(125,160);
  await page.screenshot({path:'../.build/element-picker.png',scale:'css'});
  await page.mouse.click(125,160);
  await preview('元素截图',280,100);
  assert.equal(await page.getAttribute('body','data-clicked'),null);
  assert.deepEqual(await panel.locator('#shot').evaluate(img=>{
    const c=document.createElement('canvas').getContext('2d');c.drawImage(img,0,0);
    return [...c.getImageData(5,5,1,1).data];
  }),[17,104,95,255]);
  await start();
  await page.mouse.move(130,162);
  await page.keyboard.press('ArrowUp');
  await page.mouse.click(130,162);
  await preview('元素截图',720,320);
  await start();
  await page.mouse.click(755,520);
  await preview('元素截图',220,160);
  await start();
  await page.mouse.move(290,245);await page.mouse.down();
  await page.mouse.move(70,120,{steps:5});await page.mouse.up();
  await preview('区域截图',440,250);
  const previous=await panel.getAttribute('#shot','src');
  await start();
  await page.keyboard.press('Escape');
  await panel.waitForSelector('#captureHint',{state:'hidden'});
  await start();
  await panel.evaluate(()=>document.querySelector('#cancelCapture').click());
  await panel.waitForSelector('#captureHint',{state:'hidden'});
  assert.equal(await panel.getAttribute('#shot','src'),previous);
  assert.equal(captures,4);
  assert.equal(requests.length,1);
  assert.deepEqual(errors,[]);
  console.log('Image paste, draft, model payload, element, parent, reverse drag, HiDPI crop and cancellation passed.');
} finally {await ctx.close()}

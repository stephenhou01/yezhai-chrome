import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
const panelURL='chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html';
const site='https://reading.example.test',url=site+'/article?q=256&token=test-only#chapter',clean=site+'/article?q=256#chapter';
const text='河边的树已经发芽，沿着青石板路往前走，就能看到桥下的白鹭。';
const account=crypto.randomUUID(),unexpected=[],errors=[],pushed=[];
try{
  const panel=await ctx.newPage(),page=await ctx.newPage();
  ctx.setDefaultTimeout(5500);
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  for(const p of [panel,page])p.on('pageerror',e=>errors.push(e.message));
  await ctx.route(/^https?:/,async r=>{
    const u=new URL(r.request().url()),action=u.pathname.split('/').pop();
    if(u.origin===site&&u.pathname==='/article')return r.fulfill({contentType:'text/html; charset=UTF-8',
      body:'<!DOCTYPE html><title>春日散记</title><main style="padding:40px;font:18px/1.8 system-ui"><h2>春日散记</h2><p>'+text+'</p><p>独立保存到账号</p></main>'});
    if(action==='push'){pushed.push(...r.request().postDataJSON().items);return r.fulfill({json:{ok:true}})}
    const responses={'chat-sync':{after:'0',items:[],more:false},profile:{joined:new Date().toISOString()},updates:{empty:true},connections:{connections:[]},status:{id:account,count:0},'notes-pull':{items:[],more:false,after:0},pull:{items:[],more:false,after:0}};
    if(responses[action])return r.fulfill({json:responses[action]});
    unexpected.push(u.pathname);
    await r.abort();
  });
  await panel.setViewportSize({width:415,height:620});
  await page.setViewportSize({width:880,height:380});
  await panel.goto(panelURL);
  await panel.click('[data-view=library]');
  await page.goto(url);
  const popup=page.locator('html > div').last();
  async function bookmark(index=0){
    const para=page.locator('p').nth(index);
    await para.click({clickCount:3});
    await popup.waitFor();
    const box=await popup.boundingBox();
    assert(box.width>120);
    if(!index&&await panel.locator("#results details").count()===0)await page.screenshot({path:'../.build/excerpt-menu.png'});
    await page.mouse.click(box.x+box.width-25,box.y+18);
  }
  await bookmark();
  const saved=panel.locator('#results details.excerpt');
  await saved.waitFor();
  await saved.locator('summary').click();
  assert.equal(await saved.locator('blockquote').textContent(),text);
  assert.equal(await saved.locator('a').getAttribute('href'),clean);
  assert.match(await saved.locator('.clipHeading').textContent(),/reading.example.test · 摘录「河边/);
  assert.deepEqual(await saved.locator('.clipSource dd').allTextContents(),['春日散记',clean]);
  assert.equal(await saved.locator('.clipSource a').count(),0);
  await panel.fill('#search','没有匹配');
  await page.waitForFunction(()=>document.documentElement.lastElementChild.offsetWidth<220);
  const rect=await popup.boundingBox();
  await page.mouse.click(rect.x+rect.width-32,rect.y+18);
  await panel.waitForSelector('#results details[open]');
  await panel.screenshot({path:'../.build/excerpt-library.png'});
  for(const query of ['青石板','春日','article?q=256']){
    await panel.fill('#search',query);
    await saved.waitFor();
  }
  await bookmark();
  await page.waitForFunction(()=>document.documentElement.lastElementChild.offsetWidth<220);
  assert.equal(await saved.count(),1);
  await panel.evaluate(async id=>{
    const {guest}=await import('./account.js'),{openStore}=await import('./store.js');
    const store=await openStore(id);
    await store.put('cloudEnabled',true);
    await guest.write('session',{id,token:'test',email:'test@example.invalid'});
  },account);
  await panel.close();
  await bookmark(1);
  await page.waitForFunction(()=>document.documentElement.lastElementChild.offsetWidth<220);
  const other=await ctx.newPage();
  await other.goto(panelURL);
  await other.click('[data-view=library]');
  await other.locator('.excerptPreview').getByText('独立保存到账号').waitFor();
  assert.equal(await other.locator('#results details').count(),1);
  const data=await other.evaluate(async()=>{
    const {store,guest}=await import('./account.js');
    const {plainSnapshot,readSnapshot}=await import('./snapshot.js');
    const {file}=await plainSnapshot(store);
    return {guest:await guest.clips(),account:(await readSnapshot({},file)).clips};
  });
  assert.equal(data.guest.length,1);
  assert.equal(data.guest[0].quote,text);
  assert.equal(data.account[0].url,clean);
  assert.equal(data.account[0].quote,'独立保存到账号');
  await other.waitForFunction(()=>document.getElementById('accountStatus').textContent.includes('已同步'));
  assert.equal(pushed.length,1);
  assert.equal(pushed[0].url,clean);
  assert.equal(pushed[0].quote,'独立保存到账号');
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(errors,[]);
  console.log('Chrome: floating bookmark, source, reveal, search, dedup, account, closed panel, cloud push and JSON passed');
}finally{await ctx.close()}

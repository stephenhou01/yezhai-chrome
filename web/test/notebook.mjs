import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=resolve('../extension'),url='chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html';
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
const id=crypto.randomUUID(),errors=[],uploads=new Set();
const connections=['dropbox','baidu'].map(provider=>({provider,revision:crypto.randomUUID(),clientId:'demo123',appName:'笔记',sync:true,renewable:true}));
const host='https://yezhai-chrome.vercel.app/';
try{
  const p=await ctx.newPage();
  p.setDefaultTimeout(6000);
  p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
  p.on('dialog',d=>d.accept());
  await ctx.route(/^https:/,async r=>{
    const req=r.request(),action=req.url().split('/').pop();
    if(req.url()===host)return r.fulfill({contentType:'text/html',body:'<p>Example selection</p>'});
    if(action==='updates')return r.fulfill({json:{empty:true}});
    const input=req.postDataJSON();
    if(action==='connections')return r.fulfill({json:{connections}});
    if(action==='status')return r.fulfill({json:{id,count:0}});
    if(action==='notes-pull'||action==='pull')return r.fulfill({json:{items:[],after:0,more:false}});
    if(action==='gateway'&&input.op==='list')return r.fulfill({json:{files:[]}});
    if(action==='gateway'&&input.op==='write'){
      assert(input.notes && input.name.startsWith('yez-notes-v1-'));
      assert.equal(input.data.items[0].text,'云端验证');
      uploads.add(input.provider);
    }
    if(action==='notes-push')uploads.add('cloud');
    return r.fulfill({json:{ok:true}});
  });
  await p.setViewportSize({width:530,height:700});
  await p.goto(url);
  await p.waitForSelector('#accountButton[title*="游客"]');
  await p.click('[data-view=notes]');
  for(const [title,text] of [['发布清单','检查版本号和安装包'],['周末计划','周六去美术馆'],['读书笔记','读到第三章\n\n把问题写下来，再回到原文里找答案。']]){
    await p.click('#newNote');
    await p.fill('#noteTitle',title);
    await p.fill('#noteText',text);
    await p.locator('#noteStatus').getByText('已存本机').waitFor();
  }
  await p.click('#pinNote');
  await p.locator('#noteList button').getByText('◆ 读书笔记').waitFor();
  await p.locator('#noteStatus').getByText('已存本机').waitFor();
  await p.screenshot({path:'../.build/notes-preview.png'});
  await p.fill('#noteSearch','美术馆');
  assert.equal(await p.inputValue('#noteTitle'),'周末计划');
  await p.click('#deleteNote');
  await p.reload();
  await p.waitForSelector('#accountButton[title*="游客"]');
  await p.click('[data-view=notes]');
  await p.locator('#noteList button').first().waitFor();
  assert.equal(await p.locator('#noteList button').count(),2);
  await p.setViewportSize({width:340,height:730});
  assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await p.click('#toggleList');
  assert(!await p.locator('aside').isVisible());
  await p.click('#accountButton');
  await p.click('#commandsTab');
  await p.screenshot({path:'../.build/commands-preview.png'});
  await p.click('#addCommand');
  const last=p.locator('.commandRow').last();
  await last.locator('input').fill('改写');
  await last.locator('select').selectOption('7');
  await last.locator('textarea').fill('请改写成简洁的中文。');
  await p.click('#saveCommands');
  await p.getByText('划词指令已保存').waitFor();
  const page=await ctx.newPage();
  await page.goto(host);
  await p.evaluate(async host=>{
    const [tab]=await chrome.tabs.query({url:host});
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['selection.js']});
  },host);
  await page.locator('p').click({clickCount:3});
  await page.keyboard.press('Alt+7');
  await p.waitForFunction(()=>document.querySelector('#prompt').value.includes('改写'));
  assert.match(await p.innerText('#preview'),/Example selection/);
  console.log('Guest editor, pin, search, delete, reload and web shortcut passed');
  await page.close();
  await p.evaluate(async id=>{
    const {guest}=await import('./account.js');
    await guest.write('session',{id,token:'test',email:'note@example.invalid'});
  },id);
  await p.reload();
  await p.waitForSelector('#accountButton.signed');
  await p.click('[data-view=notes]');
  await p.click('#firstNote');
  await p.fill('#noteText','云端验证');
  await p.click('#noteSettings');
  await p.waitForSelector('#note-dropbox:enabled');
  assert.equal(uploads.size,0);
  for(const target of ['baidu','cloud','dropbox'])await p.check('#note-'+target);
  await p.waitForFunction(()=>document.querySelector('#cloudReport').textContent.includes('已同步'));
  await p.screenshot({path:'../.build/sync-preview.png'});
  await p.reload();
  await p.waitForSelector('#accountButton.signed');
  await p.click('#accountButton');
  for(const target of ['baidu','cloud','dropbox'])assert(await p.isChecked('#note-'+target));
  assert.deepEqual(uploads,new Set(['cloud','dropbox','baidu']));
  assert.deepEqual(errors,[]);
  console.log('Login icon, account isolation, selective upload to three destinations passed');
} finally {await ctx.close()}

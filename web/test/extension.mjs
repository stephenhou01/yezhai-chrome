import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
try{
const p=await ctx.newPage();
const errors=[];
p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
p.setDefaultTimeout(5000);
await p.setViewportSize({width:360,height:760});
const url='chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html';
await p.goto(url);
await p.click('#accountButton');
await p.waitForSelector('#signIn');
await p.screenshot({path:'/tmp/yezhai-guest.png'});
assert.equal(await p.locator('#gate').isVisible(),false);
await p.evaluate(async()=>{
  const {store}=await import('./account.js');
  await store.save(crypto.randomUUID(),{question:'游客收藏',answer:'保留在本机',time:1});
});
await p.click('[data-view=library]');
await p.locator('#results').getByText('游客收藏').waitFor();
const id=crypto.randomUUID();
let received=0;
await p.route('https://yezhai-chrome.vercel.app/api/cloud/**',async r=>{
  const action=r.request().url().split('/').pop();
  if(action==='push')received+=r.request().postDataJSON().items.length;
  const json=action==='status'?{id,count:received}:['pull','notes-pull'].includes(action)?{items:[],after:0,more:false}:{ok:true};
  await r.fulfill({json});
});
await p.evaluate(async id=>{
  const {guest}=await import('./account.js');
  await guest.write('session',{id,token:'test',email:'reader@example.invalid'});
},id);
await p.reload();
await p.click('[data-view=library]');
await p.locator('#results').getByText(/选中网页文字/).waitFor();
await p.click('#accountButton');
await p.waitForSelector('#clip-cloud:checked:disabled');
await p.screenshot({path:'/tmp/yezhai-logged.png'});
assert.equal(received,0);
p.on('dialog',d=>d.accept());
await p.click('#importGuest');
await p.getByText('游客收藏已合并。').waitFor();
assert.equal(received,0);
const uploaded=p.waitForResponse(r=>r.url().endsWith('/api/cloud/push')&&r.ok());
await p.click('#syncAll');
await uploaded;
await p.getByText('已同步 · ',{exact:false}).first().waitFor();
assert.equal(received,1);
await p.click('#signOut');
await p.waitForFunction(()=>document.querySelector('#accountName').textContent==='游客模式' && !document.querySelector('#signIn').hidden);
await p.click('[data-view=library]');
await p.locator('#results').getByText('游客收藏').waitFor();
assert.deepEqual(errors,[]);
console.log('Extension smoke passed');
}finally{await ctx.close()}

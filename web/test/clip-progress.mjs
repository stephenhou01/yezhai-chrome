import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
const user=crypto.randomUUID(), errors=[];
const old={id:crypto.randomUUID(),time:Date.now()-86400000,question:'这个地震强度大吗',model:'OpenAI',answer:'测试回答'};
const fresh={id:crypto.randomUUID(),time:Date.now(),title:'消息中心 · 网页摘录的来源',question:'视频',model:'网页摘录',quote:'视频：40 秒高清，肝了 3 天 3 夜。',answer:'',url:'https://example.org/'};
let allow=false,writes=0,deleted=false,offline=false;
try{
  await ctx.route(/^https?:/,async r=>{
    const req=r.request();
    if(!req.url().includes('/api/cloud/'))return r.abort();
    const op=req.url().split('/').pop(),body=req.postDataJSON();
    if(offline&&op==='connections')return r.abort();
    if(op==='gateway'&&body.op==='write'){
      writes++;
      if(!allow)return r.fulfill({status:503,json:{error:'临时失败'}});
    }
    if(op==='push'&&body.items[0].deleted)deleted=true;
    const items=[old,fresh,...(deleted?[{id:fresh.id,deleted:true}]:[])].slice(Number(body.after||0));
    const data={connections:{connections:[{provider:'baidu',revision:'disk',renewable:true,sync:true}]},
      status:{id:user,count:2},pull:{items,revisions:items.map((_,i)=>String(Number(body.after)+i+1)),after:deleted?'3':'2',more:false},
      'notes-pull':{items:[],after:0,more:false}};
    await r.fulfill({json:data[op]||{ok:true}});
  });
  const p=await ctx.newPage();
  p.setDefaultTimeout(6500);
  p.on('pageerror',e=>errors.push(e.message));
  await p.setViewportSize({width:470,height:670});
  await p.goto('chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html');
  const tab=()=>p.click('[data-view=library]');
  const check=(parent,state)=>p.waitForSelector(parent+' .clipIndicator[data-state='+state+']');
  const row=item=>'#results details[data-id="'+item.id+'"]';
  await tab();
  await p.evaluate(async({user,old})=>{
    const {guest}=await import('./account.js'),{openStore}=await import('./store.js');
    await guest.merge([old]);
    const store=await openStore(user);
    await store.merge([old]);
    await store.put('cloudProgress',{after:'1',marks:{[old.id]:'saved'}});
    await store.put('neon:baidu:disk:clips','1');
    await guest.write('session',{id:user,token:'fixture',email:'reader@example.invalid'});
    store.close();
    await (await import('./library.js')).reloadClips();
  },{user,old});
  await check(row(old),'local');
  await p.reload();await tab();
  await check(row(old),'done');
  await check(row(fresh),'pending');
  await check('#sync','pending');
  assert.match(await p.getAttribute(row(fresh)+' .clipIndicator','title'),/百度网盘/);
  assert.notEqual(await p.locator('#sync .clipIndicator').evaluate(e=>getComputedStyle(e).animationName),'none');
  await p.screenshot({path:'/tmp/yez-clip-pending.png'});
  await p.fill('#search','地震');
  await p.waitForSelector(row(fresh),{state:'detached'});
  await check('#sync','pending');
  await p.click(row(old)+' summary');
  await p.waitForFunction(()=>document.querySelector('#baiduReport').dataset.state==='error');
  assert(writes>0);
  allow=true;
  await p.click('#sync');
  await check('#sync','done');
  assert(await p.locator(row(old)).evaluate(e=>e.open));
  await p.fill('#search','');
  await check(row(fresh),'done');
  await p.reload();await tab();
  await check('#sync','done');
  await check(row(old),'done');
  await check(row(fresh),'done');
  await p.setViewportSize({width:340,height:650});
  await p.screenshot({path:'/tmp/yez-clip-done.png'});
  allow=false;
  await p.click(row(fresh)+' summary');
  await p.click(row(fresh)+' .danger');
  await p.click('#deleteNow');
  await check('#sync','pending');
  await check(row(old),'done');
  assert(!deleted);
  await p.click('#sync');
  await p.waitForFunction(()=>document.querySelector('#baiduReport').dataset.state==='error');
  allow=true;
  await p.click('#sync');
  await check('#sync','done');
  assert(deleted);
  offline=true;
  await p.reload();await tab();
  await check('#sync','pending');
  await check(row(old),'pending');
  assert.match(await p.getAttribute('#sync','title'),/待确认/);
  assert.deepEqual(errors,[]);
  console.log('Guest, mixed status, filtered search, retry, reload and deletion passed');
}finally{await ctx.close()}

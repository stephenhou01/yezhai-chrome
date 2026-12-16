// Isolated browser + real cloud handler and SQL. Only auth delivery and vendor calls are fixtures.
import {chromium} from 'playwright';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {testSQL} from './sql.mjs';

const dir=resolve(process.env.EXTENSION_DIR||'../extension'),base=resolve(process.env.WEB_DIR||'.');
const {handle}=await import(base+'/lib/cloud.mjs');
const origin='http://127.0.0.1:3462',panel='chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html';
const db=new PGlite(),sql=testSQL(db);
await db.exec('CREATE SCHEMA neon_auth; CREATE TABLE neon_auth."user"(id uuid PRIMARY KEY,email text,"emailVerified" boolean,banned boolean,"createdAt" timestamptz DEFAULT now()); CREATE TABLE neon_auth.session(id uuid PRIMARY KEY,"userId" uuid,"expiresAt" timestamptz);');
await db.exec(await readFile(base+'/schema.sql','utf8'));
process.env.YEZHAI_VAULT_KEY_V1=randomBytes(32).toString('hex');
async function user(name){
  const id=randomUUID(),sid=randomUUID(),email=name+'@example.invalid';
  await sql`INSERT INTO neon_auth."user"(id,email,"emailVerified",banned) VALUES(${id},${email},true,false)`;
  await sql`INSERT INTO neon_auth.session VALUES(${sid},${id},now()+interval '1 hour')`;
  const session={user:{id,email,emailVerified:true},session:{id:sid}};
  const verifier=randomBytes(32).toString('base64url');
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  async function call(action,input,token){
    const headers={'content-type':'application/json',origin};
    if(token)headers.authorization='Bearer '+token;
    const result=await handle(new Request(origin+'/api/cloud/'+action,{method:'POST',headers,body:JSON.stringify(input)}),action,sql,async()=>session);
    assert.equal(result.status,200,action);
    return result.json();
  }
  const {code}=await call('authorize',{challenge});
  const device=await call('exchange',{code,verifier});
  return {session,device,call:(action,input)=>call(action,input,device.token)};
}
const {device,call}=await user('reader'),errors=[],writes=[],contexts=[];
await sql`UPDATE neon_auth."user" SET "createdAt"=now()-interval '12 days'`;
await call('push',{items:[{id:randomUUID(),time:Date.now(),question:'收藏的原文',answer:'原文内容',model:'测试'}]});
async function open(legacy){
  const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
  contexts.push(ctx);
  const p=await ctx.newPage();
  p.setDefaultTimeout(6000);
  p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
  await ctx.route(/^https?:/,async r=>{
    const req=r.request(),u=new URL(req.url()),action=u.pathname.split('/').pop();
    if(!u.pathname.startsWith('/api/cloud/'))return r.abort();
    if(action==='connections')return r.fulfill({json:{connections:[{provider:'dropbox',revision:'old',renewable:true}]}});
    if(action==='gateway'){writes.push(req.postDataJSON().notes?'note':'clip');return r.fulfill({json:{ok:true}})}
    const res=await handle(new Request(origin+u.pathname,{method:'POST',headers:{'content-type':'application/json',authorization:req.headers().authorization},body:req.postData()}),action,sql,async()=>null);
    if(!res.ok)errors.push(action+' '+res.status);
    await r.fulfill({status:res.status,json:await res.json()});
  });
  await p.setViewportSize({width:416,height:760});
  await p.goto(panel);
  await p.click('#accountButton');
  await p.evaluate(async({device,legacy})=>{
    const {guest}=await import('./account.js'),{openStore}=await import('./store.js');
    if(legacy){
      const store=await openStore(device.id);
      await store.put('grant-dropbox','old');
      store.close();
    }
    await guest.write('session',device);
  },{device,legacy});
  await p.reload();
  await p.waitForSelector('#accountButton.signed:enabled');
  return p;
}
async function waitUntil(p,test){
  for(let i=0;i<100;i++){
    if(await p.evaluate(test))return;
    await p.waitForTimeout(50);
  }
  assert.fail('condition not met '+test.toString());
}
try{
  const p=await open(true);
  await p.click('#accountButton');
  assert(await p.locator('#clip-dropbox').evaluate(b=>b.indeterminate));
  await p.click('#syncAll');
  await p.locator('#dropboxReport').getByText(/已同步/).waitFor();
  assert(!writes.includes('clip'));
  await p.waitForSelector('#toast',{state:'hidden'});
  await p.locator('#destinations').screenshot({path:'../.build/zodiac-sync.png'});
  await p.click('#profileLink');
  await p.getByText('13',{exact:true}).waitFor();
  await p.click('#editProfile');
  const animals=Array.from('鼠牛虎兔龙蛇马羊猴鸡狗猪');
  assert.deepEqual(await p.locator('#portraits button').evaluateAll(bs=>bs.map(b=>b.title)),animals);
  assert(await p.evaluate(async()=>{
    const img=new Image();
    img.src='avatars.png';
    await img.decode();
    const canvas=document.createElement('canvas');
    canvas.width=img.width;canvas.height=img.height;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(img,0,0);
    const size=img.width/4;
    if(img.height!==3*size)return false;
    for(let i=0;i<12;i++){
      const alpha=ctx.getImageData((i%4)*size,Math.floor(i/4)*size,size,size).data;
      let clear=0,opaque=0;
      for(let k=0;k<size*size;k++){
        const a=alpha[4*k+3],x=k%size,y=Math.floor(k/size);
        if((x<3||y<3||x>=size-3||y>=size-3)&&a!==0)return false;
        if(!a)clear++;
        if(a>240)opaque++;
      }
      if(Math.min(clear,opaque)<size*size*0.18)return false;
    }
    return [...document.querySelectorAll('.portrait')].every(el=>getComputedStyle(el).backgroundColor==='rgba(0, 0, 0, 0)');
  }));
  for(const name of animals){
    await p.click('#portraits button[title="'+name+'"]');
    assert.equal(await p.getAttribute('#portrait','data-zodiac'),name);
    assert.equal(await p.getAttribute('#portraits button[aria-pressed=true]','title'),name);
  }
  await p.fill('#nickname','林间拾页');
  await p.click('#portraits button[title=龙]');
  await p.click('#saveProfile');
  await p.locator('#displayName').getByText('林间拾页').waitFor();
  await p.click('#addTask');
  await p.fill('#noteTitle','跟进设计稿');
  await p.fill('#noteText','下午和小组确认下周的发布安排。');
  await p.click('#remindNote');
  await p.click('#inHour');
  await p.click('#setReminder');
  await p.waitForSelector('#noteReminder');
  await p.click('#remindNote');
  await p.click('#clearReminder');
  await p.waitForSelector('#noteReminder',{state:'hidden'});
  await p.click('#remindNote');await p.click('#inHour');await p.click('#setReminder');
  await p.waitForSelector('#noteReminder');
  await p.locator('#noteList').getByText('跟进设计稿').waitFor();
  await p.waitForSelector('#toast',{state:'hidden'});
  await p.screenshot({path:'../.build/zodiac-notebook.png'});
  await p.click('#noteSettings');
  await p.click('#syncAll');
  await waitUntil(p,async()=>{
    const {notes}=await import('./destinations.js');
    const [n]=await notes.clips();
    return n.remindAt && (await notes.get('cloudProgress')).marks[n.id]===n.stamp;
  });
  await p.waitForTimeout(500);
  assert(writes.includes('note')&&!writes.includes('clip'));
  await p.check('#clip-dropbox');
  await p.click('#syncAll');
  await waitUntil(p,async()=>!!await (await import('./account.js')).store.get('neon:dropbox:old:clips'));
  assert(writes.includes('clip'));
  await p.uncheck('#clip-dropbox');
  await waitUntil(p,async()=>{
    const {store}=await import('./account.js');
    return (await store.get('grant-dropbox'))===null && (await store.get('clip-dropbox:old'))===false;
  });
  const second=await open(false);
  await second.waitForSelector('#accountButton.portrait[data-zodiac=龙]');
  await second.click('#accountButton');
  await second.click('#accountName');
  await second.getByText('林间拾页',{exact:true}).first().waitFor();
  await second.waitForSelector('.taskRow');
  await second.waitForFunction(()=>document.querySelector('#profileClips').textContent==='1' && document.querySelector('#lastSync').textContent.includes(':'));
  assert.equal(await second.innerText('#profileClips'),'1');
  assert.equal(await second.innerText('#profileNotes'),'1');
  assert.notEqual(await second.innerText('#lastSync'),'暂无记录');
  await second.clock.install();
  await second.reload();
  await second.waitForSelector('#accountButton.portrait[data-zodiac=龙]');
  await second.clock.fastForward(3700000);
  await second.waitForSelector('#accountButton.due');
  await second.click('#accountButton');
  await second.waitForSelector('#profile');
  await second.waitForFunction(()=>document.querySelector('#profileClips').textContent==='1');
  await second.screenshot({path:'../.build/zodiac-due.png'});
  await second.click('#editProfile');
  await second.screenshot({path:'../.build/zodiac-edit.png'});
  await second.setViewportSize({width:320,height:680});
  assert(await second.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await second.locator('#portraits').screenshot({path:'../.build/zodiac-narrow.png'});
  await second.click('#cancelProfile');
  await second.click('.taskRow button:first-child');
  assert.equal(await second.inputValue('#noteTitle'),'跟进设计稿');
  await second.click('#accountButton');
  await second.click('.taskRow button:last-child');
  await second.waitForSelector('#accountButton.due',{state:'detached'});
  assert.equal(await second.innerText('#profileNotes'),'1');
  await second.reload();
  await second.waitForSelector('#accountButton.portrait[data-zodiac=龙]');
  assert(!await second.locator('#accountButton').evaluate(el=>el.classList.contains('due')));
  assert.deepEqual(errors,[]);
  console.log('Two browsers, profile, legacy grants, combined sync, reminder timing, navigation and completion passed');
}finally{for(const c of contexts)await c.close();await db.close()}

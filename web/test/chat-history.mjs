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
const owner=await user('owner');
const contexts=[],requests=[],errors=[],calls=[];
async function open(signed=true){
  const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
  contexts.push(ctx);
  const p=await ctx.newPage();
  p.setDefaultTimeout(5000);
  p.on('pageerror',e=>errors.push(e.message));
  await p.setViewportSize({width:390,height:695});
  await ctx.route(/^https?:/,async r=>{
    const req=r.request(),op=req.url().split('/').pop();
    if(op==='updates')return r.fulfill({json:{empty:true}});
    const input=req.postDataJSON();
    if(op==='responses'){
      requests.push(input);
      return r.fulfill({contentType:'text/event-stream',body:'data: {"type":"response.output_text.delta","delta":"这是第'+requests.length+'次回答。"}\n\ndata: {"type":"response.completed"}\n\n'});
    }
    if(op==='chat-sync'){
      calls.push(input);
      assert.equal(req.headers().authorization,'Bearer '+owner.device.token);
      return r.fulfill({json:await owner.call(op,input)});
    }
    if(op==='connections')return r.fulfill({json:{connections:[]}});
    if(op==='status')return r.fulfill({json:{id:owner.device.id,count:0}});
    if(op.endsWith('pull'))return r.fulfill({json:{items:[],after:0,more:false}});
    return r.fulfill({json:{ok:true}});
  });
  await p.goto(panel);
  await p.waitForSelector('#accountButton:enabled');
  await p.evaluate(async session=>{
    const {guest}=await import('./account.js');
    if(session)await guest.write('session',session);
    const v=session?await (await import('./store.js')).openStore(session.id):guest;
    await v.write('settings',{policy:'openai',openaiKey:'sk-test',openaiModel:'gpt-5.4-mini'});
  },signed?owner.device:null);
  await p.reload();
  await p.waitForSelector('#accountButton:enabled');
  return p;
}
async function send(p,q){
  if(q)await p.fill('#prompt',q);
  await p.click('#send');
  await p.waitForSelector('#follow:visible');
  await p.waitForSelector('#prompt:enabled');
}
async function list(p,n){
  await p.click('#historyButton');
  await p.waitForFunction(n=>document.querySelectorAll('.openChat').length===n,n);
}
try{
  const a=await open();
  const quote='城市里的通风廊道，常常顺着河道和绿地延伸。'.repeat(6)+'<b>完整选文</b>';
  await a.evaluate(async text=>(await import('./chat.js')).attachQuote({type:'quote',text,commandId:'explain'}),quote);
  await a.waitForFunction(()=>document.querySelector('#prompt').value.includes('解释'));
  const question=await a.inputValue('#prompt');
  await send(a);
  assert.equal(await a.textContent('.question mark'),'“'+quote+'”');
  assert.equal(await a.locator('.question b').count(),0);
  assert((await a.textContent('.question')).endsWith(question));
  await a.screenshot({path:'../.build/quote-chat.png'});
  await a.click('#follow');await send(a,'多举个例子');
  assert.equal(requests[1].input.length,3);
  assert(requests[1].input[2].content[0].text.includes(quote));
  await send(a,'独立问题');
  assert.equal(requests[2].input.length,1);
  assert(!JSON.stringify(requests[2]).includes(quote));
  assert.equal(await a.locator('.question').count(),1);
  await a.reload();await a.waitForSelector('#accountButton:enabled');
  await list(a,2);
  assert(await a.isChecked('#syncChats'));
  await a.click('#syncChatsNow');
  await a.waitForFunction(()=>document.querySelector('#historyState').textContent.includes('上次同步'));
  await a.screenshot({path:'../.build/history.png'});
  const b=await open();
  await list(b,2);
  await b.fill('#historyQuery','多举个例子');
  await b.click('.openChat');
  assert.equal(await b.locator('.question').count(),2);
  assert.equal(await b.textContent('.question mark'),'“'+quote+'”');
  await send(b,'再简练点');
  assert.equal(requests[3].input.length,5);
  await list(b,2);
  await b.uncheck('#syncChats');
  await b.waitForFunction(()=>document.querySelector('#historyState').textContent.includes('仅存本机'));
  await b.click('#closeHistory');await send(b,'本地隐私问题');
  await list(b,3);
  await b.uncheck('#retainChats');await b.waitForSelector('#syncChats:disabled');
  await b.click('#closeHistory');await send(b,'不保存的内容');
  await list(b,3);
  assert(!/不保存的内容/.test(await b.innerText('#historyRows')));
  await b.check('#retainChats');await b.check('#syncChats');await b.click('#syncChatsNow');
  await b.waitForFunction(()=>document.querySelector('#historyState').textContent.includes('上次同步'));
  assert(!JSON.stringify(calls).includes('本地隐私问题'));
  assert(!JSON.stringify(calls).includes('不保存的内容'));
  assert.equal((await owner.call('chat-sync',{items:[],after:'0'})).items.length,4);
  await b.fill('#historyQuery','通风');
  await b.click('.historyRow .danger');await b.click('.historyRow .danger');
  await b.waitForFunction(()=>!document.querySelector('.historyRow'));
  await b.click('#syncChatsNow');
  await b.waitForFunction(()=>document.querySelector('#historyState').textContent.includes('上次同步'));
  assert.equal((await owner.call('chat-sync',{items:[],after:'0'})).items.filter(t=>!t.deleted).length,1);
  const guest=await open(false);await send(guest,'游客问题');await list(guest,1);
  assert(await guest.isDisabled('#syncChats'));
  assert.deepEqual(errors,[]);
  console.log('Independent sessions, full quote + prompt, followups, reopen, Neon protocol, two devices, deletion, local-only, opt-out and guest passed.');
}finally{await Promise.all(contexts.map(c=>c.close()));await db.close()}

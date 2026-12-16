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
const owner=await user('owner'),reader=await user('reader');
const key='sk-test-'+randomBytes(12).toString('hex');
await owner.call('host',{provider:'openai',revision:null,data:{key,policy:'openai',openaiModel:'gpt-5.4',bailianModel:'qwen'}});
let vendor=0;
const originalFetch=globalThis.fetch;
globalThis.fetch=async(url,options)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  assert.equal(options.headers.Authorization,'Bearer '+key);
  vendor++;
  return Response.json({output:[{content:[{text:'测试已收到'}]}],usage:{input_tokens:16,output_tokens:7}});
};
const contexts=[],errors=[];
async function browser(actor){
  const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
  contexts.push(ctx);
  ctx.setDefaultTimeout(6500);
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await ctx.route(/^https?:/,async r=>{
    const req=r.request(),u=new URL(req.url());
    if(u.pathname==='/api/updates')return r.fulfill({json:{empty:true}});
    if(u.pathname.startsWith('/api/auth/'))return r.fulfill({json:actor.session});
    if(!u.pathname.startsWith('/api/cloud/'))return u.origin===origin?r.continue():r.abort();
    const action=u.pathname.split('/').pop(),headers={'content-type':'application/json',origin};
    if(req.headers().authorization)headers.authorization=req.headers().authorization;
    const res=await handle(new Request(origin+u.pathname,{method:'POST',headers,body:req.postData()}),action,sql,async()=>actor.session);
    const body=await res.text();
    if(actor===reader&&body.includes(key))errors.push('unexpected credential response');
    return r.fulfill({status:res.status,contentType:res.headers.get('content-type'),body});
  });
  const p=await ctx.newPage();
  await p.goto(panel);
  await p.evaluate(async device=>{const {guest}=await import('./account.js');await guest.write('session',device)},actor.device);
  await p.reload();
  await p.click('#accountButton');
  return {p,web:await ctx.newPage()};
}
try{
  const a=await browser(owner),b=await browser(reader);
  await a.p.click('#invitation summary');
  await a.p.check('#share-openai');
  await a.p.click('#inviteCreate');
  await a.p.waitForSelector('#inviteUrl');
  const invite=new URL(await a.p.inputValue('#inviteUrl'));
  await b.web.goto(origin+'/'+invite.hash);
  await b.web.getByRole('button',{name:/用 reader.*加入/}).click();
  await b.web.getByText('子账号 · 共享服务已启用').waitFor();
  await b.p.reload();
  await b.p.click('#accountButton');
  await b.p.selectOption('#source-openai','shared');
  await Promise.all([b.p.waitForEvent('load'),b.p.click('#applySources')]);
  await b.p.waitForSelector('#source-openai');
  await b.p.click('[data-view=chat]');
  await b.p.fill('#prompt','第一次使用');
  await b.p.click('#send');
  await b.p.getByText('测试已收到').waitFor();
  assert.equal(vendor,1);
  await a.web.goto(origin+'/#team');
  await a.web.locator('.member summary').click();
  await a.web.getByText(/今日 1 .*50/).waitFor();
  await a.web.uncheck('.member [name=openai]');
  await a.web.getByRole('button',{name:'保存权限和额度'}).click();
  await a.web.getByText('已更新。',{exact:true}).waitFor();
  await b.p.fill('#prompt','撤销后再试');
  await b.p.click('#send');
  await b.p.locator('.error').getByText(/权限|暂停/).first().waitFor();
  assert.equal(vendor,1);
  assert.equal(await b.p.inputValue('#prompt'),'撤销后再试');
  assert.deepEqual(errors,[]);
  console.log('Two profiles: create, join, shared AI, metering and live revocation passed');
}finally{
  globalThis.fetch=originalFetch;
  await Promise.all(contexts.map(ctx=>ctx.close()));
  await db.close();
}

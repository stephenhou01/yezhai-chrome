import {chromium} from 'playwright';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {testSQL} from './sql.mjs';
const dir=resolve(process.env.EXTENSION_DIR||'../extension'),base=resolve(process.env.WEB_DIR||'.');
const {archive}=await import(base+'/lib/archive.mjs'),{backup}=await import(base+'/lib/daily.mjs');
const db=new PGlite(),sql=testSQL(db),id=crypto.randomUUID();
await db.exec('CREATE SCHEMA neon_auth; CREATE TABLE neon_auth."user"(id uuid PRIMARY KEY); CREATE TABLE neon_auth.session(id uuid PRIMARY KEY,"userId" uuid,"expiresAt" timestamptz);');
await db.exec(await readFile(base+'/schema.sql','utf8'));
await sql`INSERT INTO neon_auth."user" VALUES(${id})`;
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
try{
  const p=await ctx.newPage(),errors=[],calls=[];
  p.setDefaultTimeout(6500);
  p.on('pageerror',e=>errors.push(e.message));
  await ctx.route(/^https:/,async r=>{
    const req=r.request(),action=req.url().split('/').pop();
    calls.push(action);
    if(action.startsWith('archive-')){
      assert.equal(req.headers().authorization,'Bearer test');
      return r.fulfill({json:await archive(sql,id,action,req.postDataJSON())});
    }
    const responses={updates:{empty:true},connections:{connections:[]},status:{id,count:0}};
    return r.fulfill({json:responses[action]||{ok:true,items:[],after:0,more:false}});
  });
  await p.setViewportSize({width:375,height:780});
  await p.goto('chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html');
  await p.waitForSelector('#accountButton[title*="游客"]');
  assert.equal(await p.locator('#neonBackup').count(),0);
  await p.evaluate(async id=>{
    const {guest}=await import('./account.js');
    await guest.write('session',{id,token:'test',email:'test@example.invalid'});
  },id);
  await p.reload();
  await p.waitForSelector('#accountButton.signed');
  await p.click('#accountButton');
  const box=p.locator('#syncGrid'),btn=text=>box.getByRole('button',{name:text,exact:true});
  const toggle=btn('页摘云（Neon）'),history=box.locator('#backupHistory');
  await toggle.waitFor();
  assert(await history.isHidden());
  assert.equal(await box.locator('tr:has(#clip-cloud) #neonBackup button').count(),2);
  assert(!calls.includes('archive-list'));
  const section=p.locator('#destinations');
  await section.evaluate(e=>e.scrollIntoView({block:'start'}));
  await section.screenshot({path:'../.build/neon-compact.png'});
  await btn('一键下载').click();
  await box.getByText(/暂无云端备份/).waitFor();
  await btn('立刻备份').click();
  await box.getByText(/本机暂无/).waitFor();
  assert(!calls.includes('archive-save'));
  const clipId=crypto.randomUUID(),noteId=crypto.randomUUID();
  await p.evaluate(async({clipId,noteId})=>{
    const {store}=await import('./account.js'),{notes}=await import('./destinations.js'),{revise}=await import('./note-data.js');
    await store.save(clipId,{question:'Q',answer:'A',time:123});
    await notes.merge([revise({id:noteId,title:'旧标题',text:'内容',pinned:true,folder:'收藏笔记',position:-4321})]);
  },{clipId,noteId});
  await btn('立刻备份').click();
  await box.getByText(/已备份/).waitFor();
  assert.equal(await box.locator('option').count(),1);
  assert(!calls.includes('push')&&!calls.includes('notes-push'));
  const pending=p.waitForEvent('download');
  await btn('一键下载').click();
  const json=JSON.parse(await readFile(await (await pending).path(),'utf8'));
  assert.equal(json.clips[0].answer,'A');
  assert.equal(json.notes[0].text,'内容');
  assert.equal(json.notes[0].folder,'收藏笔记');
  assert.equal(json.notes[0].position,-4321);
  await p.evaluate(async()=>{
    const {store}=await import('./account.js'),{notes}=await import('./destinations.js'),{revise}=await import('./note-data.js');
    await store.merge([{id:(await store.clips())[0].id,deleted:true}]);
    await notes.merge([revise({...((await notes.clips())[0]),title:'新版'})]);
  });
  assert(await history.isHidden());
  await toggle.click();
  await history.waitFor();
  await btn('恢复到本机').click();
  await btn('确认恢复').click();
  await box.getByText(/已恢复 · 收藏 1 条 · 记事本 1 条/).waitFor();
  await btn('恢复到本机').click();
  await box.getByText(/无需恢复/).waitFor();
  await box.evaluate(e=>e.scrollIntoView({block:'center'}));
  await p.screenshot({path:'../.build/neon-browser.png'});
  assert.deepEqual(await p.evaluate(async()=>{
    const {notes}=await import('./destinations.js');
    return (await notes.clips()).map(n=>n.title).sort();
  }),['新版','旧标题'].sort());
  await toggle.click();
  await btn('立刻备份').click();
  await box.getByText(/已备份 · 收藏 1 条 · 记事本 2 条/).waitFor();
  assert(await p.evaluate(async()=>{
    const {notes}=await import('./destinations.js');
    return (await notes.clips()).every(n=>n.folder==='收藏笔记'&&n.position===-4321);
  }));
  const note=json.notes[0];
  await sql`INSERT INTO yz_note(owner,id,stamp,deleted,body) VALUES(${id},${noteId},${note.stamp},false,${JSON.stringify(note)}::jsonb)`;
  await backup(sql);
  async function getJSON(name){
    const pending=p.waitForEvent('download');
    await btn(name).click();
    return JSON.parse(await readFile(await (await pending).path(),'utf8'));
  }
  assert.equal((await getJSON('一键下载')).notes.length,2);
  await toggle.click();
  await p.waitForFunction(()=>document.querySelectorAll('#backupHistory option').length===3);
  await history.locator('select').selectOption({index:1});
  assert.equal((await getJSON('一键下载')).notes.length,2);
  assert.deepEqual(await getJSON('下载此版本'),json);
  await history.locator('select').selectOption({index:2});
  await btn('恢复到本机').click();
  await box.getByText(/无需恢复/).waitFor();
  await p.setViewportSize({width:320,height:700});
  assert(await section.evaluate(e=>e.scrollWidth<=e.clientWidth));
  await toggle.click();
  assert(await history.isHidden());
  assert(await box.evaluate(e=>e.querySelector('#neonBackup button').offsetTop===e.querySelector('#neonBackup button:last-of-type').offsetTop));
  await sql`UPDATE yz_manual_backup SET created_at=created_at-interval '2 days' WHERE owner=${id}`;
  const latest=await getJSON('一键下载');
  assert.equal(latest.clips.length,0);
  assert.deepEqual(latest.notes,[note]);
  assert.deepEqual(errors,[]);
  console.log('Chrome + Postgres: backup, JSON, note history, restore, deduplication, narrow layout passed');
}finally{await ctx.close();await db.close()}

import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {excerpt,saveExcerpt,isExcerpt} from '../../extension/excerpt.js';
import {openStore} from '../../extension/store.js';
import {syncDrive} from '../../extension/drives.js';
import {batch} from '../lib/validate.mjs';

test('right-click selection saves the page, protects URL parameters and uses bookmark sync',async t=>{
  const menus=[],messages=[];
  const event=()=>({addListener(fn){this.fire=fn}});
  const contextMenus={onClicked:event(),create:m=>menus.push(m),removeAll:fn=>fn()};
  const runtime={getManifest:()=>({version:'2.5.1'}),getURL:name=>'chrome-extension://test/'+name,
    onInstalled:event(),onStartup:event(),onMessage:event()};
  globalThis.chrome={runtime,contextMenus,action:{onClicked:event()},storage:{local:{get:async()=>({nextUpdateCheck:Date.now()+90000})},onChanged:event()},
    alarms:{onAlarm:event(),get:async()=>null,create(){}},notifications:{onClicked:event(),onButtonClicked:event()},
    scripting:{executeScript:async({args})=>messages.push(args[0])}};
  t.after(()=>delete globalThis.chrome);
  await import('../../extension/worker.js');
  runtime.onInstalled.fire();
  await tick();
  const menu=menus.find(m=>m.id==='bookmark');
  assert.equal(menu.title,'收藏选文到页摘');
  assert.deepEqual(menu.contexts,['selection']);
  const text='读书摘录\n'+'完整原文'.repeat(4500);
  const tab={id:1,title:'全文测试',url:'https://example.org/test?q=1&access_token=hidden#section'};
  const info={menuItemId:menu.id,pageUrl:tab.url,selectionText:text};
  await contextMenus.onClicked.fire(info,tab);
  assert.deepEqual(messages,['已收藏选文和网址 · 18004 字 · 超过 1000 字']);
  const store=await openStore();
  t.after(()=>store.close());
  const [item]=await store.clips();
  assert.equal(item.quote,text);
  assert.equal(item.url,'https://example.org/test?q=1#section');
  assert.equal(item.title,tab.title);
  assert(isExcerpt(batch([item])[0].body));
  assert(!JSON.stringify(item).includes('hidden'));
  for(const name of ['dropbox','baidu']){
    const files=new Map(),remote={list:async()=>Array.from(files.keys()).map(name=>({name})),
      read:async f=>files.get(f.name),write:async(k,v)=>files.set(k,v)};
    const copy=await openStore(crypto.randomUUID());
    await syncDrive(store,remote,name);
    await syncDrive({...copy,owner:store.owner},remote,name);
    assert.deepEqual(await copy.clips(),[item]);
    copy.close();
  }
  await store.save(item.id,{deleted:true});
  await Promise.all([saveExcerpt(text,tab),saveExcerpt(text,tab)]);
  assert.equal((await store.clips()).length,1);
  await saveExcerpt(text,{...tab,url:'https://example.org/other'});
  assert.equal((await store.clips()).length,2);
  assert.throws(()=>excerpt(' ',tab));
  assert.throws(()=>excerpt('字'.repeat(110000),tab),/分段/);
  assert.throws(()=>excerpt('选文',{url:'chrome://settings'}));
});

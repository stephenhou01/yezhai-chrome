import {revise} from '../../extension/note-data.js';
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../../extension/store.js';
import {plainSnapshot,readSnapshot} from '../../extension/snapshot.js';
import {syncDrive} from '../../extension/drives.js';
import {syncCloud,login} from '../../extension/cloud.js';
import {baiduDrive} from '../../extension/baidu.js';
import {dropbox} from '../../extension/dropbox.js';
import {md5} from '../../extension/md5.js';

const clip=()=>({id:crypto.randomUUID(),question:'问题',answer:'答案',time:1,token:'never',url:'https://example.com/?token=never'});
test('local isolation, encrypted credentials, selective plaintext backup and deletion priority',async()=>{
  const a=await openStore(), b=await openStore(crypto.randomUUID()),item=clip();
  await a.merge([item]);
  await a.write('settings',{openaiKey:'never'});
  assert.equal((await a.read('settings')).openaiKey,'never');
  assert(!JSON.stringify(await a.get('private:settings')).includes('never'));
  assert.equal((await b.rows()).length,0);
  assert.equal(await b.read('settings'),null);
  const {file}=await plainSnapshot(a);
  assert(!(await file.text()).includes('never'));
  assert.equal((await readSnapshot({},file)).clips[0].answer,'答案');
  await a.save(item.id,{deleted:true});
  await a.merge([item]);
  assert.equal((await a.clips()).length,0);
  a.close();b.close();
});

test('two devices sync Dropbox-style and Baidu-style batches, retry, replay and isolation',async()=>{
  const a=await openStore(crypto.randomUUID()),b=await openStore(crypto.randomUUID());
  const files=new Map(),item=clip();
  const cloud={list:async()=>[...files.keys()].reverse().map(name=>({name})),
    write:async(name,data)=>files.set(name,data),read:async file=>files.get(file.name)};
  const device={...b,owner:a.owner};
  await a.merge([item]);
  await assert.rejects(syncDrive(a,{...cloud,write:async()=>{throw Error('offline')}},'dropbox'));
  await syncDrive(a,cloud,'dropbox');
  assert.equal(files.size,1);
  await syncDrive(b,cloud,'dropbox');
  assert.equal((await b.clips()).length,0);
  await syncDrive(device,cloud,'dropbox');
  assert.equal((await b.clips()).length,1);
  await b.save(item.id,{deleted:true});
  await syncDrive(device,cloud,'dropbox');
  await syncDrive(a,cloud,'dropbox');
  assert.equal((await a.clips()).length,0);
  assert.equal(files.size,2);
  await syncDrive(a,cloud,'baidu');
  assert.equal(files.size,2);
  assert(!JSON.stringify([...files.values()]).includes('never'));
  a.close();b.close();
});

test('pull-only never pushes, retries are safe, deleted records are not resurrected',async()=>{
  const a=await openStore(crypto.randomUUID()),item=clip();
  await a.merge([item]);
  let uploads=0,changes=[];
  const api=async(action,data)=>{
    if(action==='pull')return {items:changes.slice(data.after),after:changes.length,more:false};
    uploads++;
    if(uploads===1)throw Error('offline');
    changes.push(...data.items);
  };
  await syncCloud(a,api,false);
  assert.equal(uploads,0);
  await assert.rejects(syncCloud(a,api,true));
  await syncCloud(a,api,true);
  changes.push({id:item.id,deleted:true});
  await syncCloud(a,api,true);
  await syncCloud(a,api,true);
  assert.equal((await a.clips()).length,0);
  assert.equal(uploads,2);
  a.close();
});

test('Baidu download checks metadata, destination and content',async t=>{
  const bytes=new TextEncoder().encode('{"ok":true}');
  const file={name:'a.json',fs_id:12,size:bytes.length,md5:md5(bytes)};
  let dlink='https://pan.baidu.com/api/download',downloads=0;
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url);
    if(u.searchParams.get('method')==='list')return Response.json({errno:0,list:[{...file,server_filename:file.name}]});
    if(u.searchParams.get('method')==='filemetas')return Response.json({errno:0,list:[{path:'/apps/test/a.json',dlink}]});
    downloads++;
    return new Response(bytes);
  });
  const remote=baiduDrive({appName:'test',token:'test',expiresAt:Date.now()+30000});
  const [row]=await remote.list('a');
  assert.deepEqual(await remote.read(row),{ok:true});
  dlink='https://invalid.example/';
  await assert.rejects(remote.read(row));
  assert.equal(downloads,1);
});

test('Dropbox pagination ignores old files and other scopes',async t=>{
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/token'))return Response.json({access_token:'test',expires_in:3600});
    if(url.endsWith('/continue'))return Response.json({entries:[{'.tag':'file',name:'ok-1'}],has_more:false});
    return Response.json({entries:[{'.tag':'file',name:'yez-v1.json'}],cursor:'x',has_more:true});
  });
  const remote=await dropbox({clientId:'mock',refresh:'mock'})(new AbortController().signal);
  assert.equal((await remote.list('ok-')).length,1);
});

test('Chrome login checks redirect/state and exchanges a PKCE-bound code',async t=>{
  const redirect='https://test.chromiumapp.org/yezhai';
  let challenge,valid=false;
  globalThis.chrome={identity:{getRedirectURL:()=>redirect,launchWebAuthFlow:async({url})=>{
    const params=new URL(url).searchParams;
    challenge=params.get('challenge');
    return redirect+'?code=abc&state='+(valid?params.get('state'):'bad');
  }}};
  t.after(()=>delete globalThis.chrome);
  let calls=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(url.endsWith('/api/auth/get-session'))return Response.json(null);
    calls++;
    const {verifier}=JSON.parse(init.body);
    assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256',Buffer.from(verifier))).toString('base64url'),challenge);
    return Response.json({token:'ok'});
  });
  await assert.rejects(login());
  assert.equal(calls,0);
  valid=true;
  assert.equal((await login()).token,'ok');
});

test('v1 migration uses the original password once and keeps the legacy store intact',async()=>{
  const {getHeader,legacyKey,unlock,encrypt,base64}=await import('../../extension/vault.js');
  await getHeader();
  const db=await new Promise(resolve=>{
    const req=indexedDB.open('yezhaiv1');
    req.onsuccess=()=>resolve(req.result);
  });
  const header={salt:base64(crypto.getRandomValues(new Uint8Array(16)))};
  const key=await legacyKey('legacy-fixture-only',header);
  header.check=await encrypt(key,'check','页摘');
  const item=clip();
  const box=await encrypt(key,item.id,item);
  const tx=db.transaction(['private','clips'],'readwrite');
  tx.objectStore('private').put(header,'header');
  tx.objectStore('clips').put({id:item.id,box});
  await new Promise(resolve=>{tx.oncomplete=resolve});
  await assert.rejects(unlock('wrong'));
  const old=await unlock('legacy-fixture-only');
  const next=await openStore(crypto.randomUUID());
  await next.merge(await old.clips());
  await next.merge(await old.clips());
  assert.equal((await next.clips()).length,1);
  assert.equal((await old.clips()).length,1);
  assert.equal((await next.clips())[0].id,item.id);
  next.close();db.close();
});

test('notes merge across two drives, separate from clips, latest edit and deletion win on replay',async()=>{
  const a=await openStore(crypto.randomUUID(),true);
  const b={...await openStore(crypto.randomUUID(),true),owner:a.owner};
  const library=await openStore(a.owner);
  const drive=()=>{
    const files=new Map();
    return {list:async()=>[...files.keys()].reverse().map(name=>({name})),
      write:async(name,data)=>files.set(name,data),read:async file=>files.get(file.name)};
  };
  const drop=drive(),pan=drive();
  const n=revise({id:crypto.randomUUID(),title:'读书',text:'第一行',pinned:false});
  const edit=revise({...n,text:'第一行\n第二行',pinned:true,folder:'书摘',position:-250});
  await a.merge([n]);await syncDrive(a,drop,'dropbox');
  await a.merge([edit]);await syncDrive(a,drop,'dropbox');
  await syncDrive(library,drop,'dropbox');
  assert.equal((await library.rows()).length,0);
  await syncDrive(b,drop,'dropbox');
  assert.deepEqual(await b.clips(),[edit]);
  await syncDrive(b,pan,'baidu');
  await syncDrive(a,pan,'baidu');
  await a.merge([revise({...edit,deleted:true})]);
  await syncDrive(a,pan,'baidu');
  await syncDrive(b,pan,'baidu');
  await b.merge([edit]);
  assert.deepEqual(await b.clips(),[]);
  a.close();b.close();library.close();
});

test('incremental queue survives retry, concurrent edits, remote conflicts and deletion',async()=>{
  const id=crypto.randomUUID();
  const a=await openStore(id,true),b=await openStore(id,true);
  const remote=[],pushes=[];
  const api=async(op,body)=>{
    if(op==='pull')return {items:remote.slice(body.after),after:remote.length};
    pushes.push(body.items);
    remote.push(...body.items);
  };
  const first=revise({id:crypto.randomUUID(),title:'A',text:'first',pinned:false});
  await a.merge([first]);
  await syncCloud(a,api,true);
  assert.deepEqual(await a.changes(true),[]);
  const next=revise({...first,text:'second'}),last=revise({...next,text:'third'});
  await a.merge([next]);
  await syncCloud(a,async(op,body)=>{
    if(op==='push')await b.merge([last]);
    return api(op,body);
  },true);
  assert.deepEqual(await a.changes(true),[last]);
  await assert.rejects(syncCloud(a,async(op,body)=>{
    if(op==='push')throw Error('offline');
    return api(op,body);
  },true),/offline/);
  assert.deepEqual(await b.changes(true),[last]);
  await syncCloud(b,api,true);
  const local=revise({...last,text:'local'});
  await a.merge([local]);
  remote.push(revise({...local,text:'remote wins'}));
  await syncCloud(a,api,true);
  assert.deepEqual(await a.changes(true),[]);
  assert.equal((await a.clips())[0].text,'remote wins');
  const removed=revise({...local,deleted:true});
  await a.merge([removed]);
  await syncCloud(a,api,true);
  assert.equal(await syncCloud(a,api,true),false);
  assert.deepEqual(pushes,[[first],[next],[last],[removed]]);
  a.close();b.close();
});

import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../../extension/store.js';
import {syncCloud} from '../../extension/cloud.js';
import {pendingClips} from '../../extension/drives.js';

const clip=()=>({id:crypto.randomUUID(),time:1,question:'A',answer:'B'});
const targets=['cloud','dropbox','baidu'].map(provider=>({provider,label:provider,binding:'disk'}));
test('receipts cover old clips, partial pages, deletion and separate drive bindings',async()=>{
  const store=await openStore(crypto.randomUUID());
  const old=clip(),a=clip(),b=clip(),rows=[old,a,b];
  const pending=()=>pendingClips(store,rows,targets);
  const base='9007199254740991',first='9007199254740992',last='9007199254740993';
  await store.merge([old]);
  await store.put('cloudProgress',{after:base,marks:{[old.id]:'saved'}});
  await store.put('neon:dropbox:disk:clips',first);
  await store.put('neon:baidu:disk:clips',base);
  assert.deepEqual([...(await pending()).keys()],[a.id,b.id]);
  await syncCloud(store,async(_,body)=>{
    assert.equal(body.progress,true);
    return {items:[a,b],revisions:[first,last],after:last,more:false};
  },true);
  assert.deepEqual([...(await pending())],[[a.id,['baidu']],[b.id,['dropbox','baidu']]]);
  await store.put('neon:dropbox:disk:clips',last);
  await store.put('neon:baidu:other:clips',last);
  await store.put('neon:baidu:disk:notes',last);
  assert.deepEqual((await pending()).get(b.id),['baidu']);
  await store.put('neon:baidu:disk:clips',last);
  assert.equal((await pending()).size,0);
  old.deleted=true;
  await store.merge([old]);
  assert.equal((await pending()).get(old.id).length,3);
  let pushed=false;
  await assert.rejects(syncCloud(store,async action=>{
    if(pushed)throw Error('lost pull');
    if(action==='push')pushed=true;
    return {items:[],after:last};
  },true),/lost pull/);
  assert.deepEqual((await pending()).get(old.id),['dropbox','baidu']);
  store.close();
});
test('guest receipts use exact marks and do not cross accounts or drive bindings',async()=>{
  const a=clip(),b=clip();
  const state={'progress:dropbox-disk':{marks:{[a.id]:'saved',[b.id]:'deleted'}},
    'progress:baidu-disk':{marks:{[a.id]:'saved'}},'progress:baidu-old':{marks:{[b.id]:'deleted'}}};
  const store={owner:'guest',get:async key=>state[key]};
  assert.deepEqual([...await pendingClips(store,[a,{...b,deleted:true}],targets.slice(1))],[[b.id,['baidu']]]);
  assert.equal((await pendingClips(store,[a],[])).size,0);
  assert.equal((await pendingClips(store,[a],[{label:'expired'}])).size,1);
});

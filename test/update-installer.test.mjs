import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick,setTimeout as wait} from 'node:timers/promises';
import {fixture} from './update-fixture.mjs';
import {detectInstaller,publicStatus,instructions} from '../extension/installer.js';
import {extensionId,host} from '../extension/release.js';

const binding='bd723842-35c5-4ac6-8b5f-3662c4c8cf10';
const version='3.1.3',next='3.1.4';
const origin='chrome-extension://'+extensionId+'/';

async function start(t,os){
  const {release,load}=fixture(t);
  const mock={release:release(next),read:()=>Response.json({binding}),probe:()=>({ok:true,version})};
  const calls={probe:0,read:0,apply:0,remote:0,reload:0,tabs:0,download:0};
  const state={nextUpdateCheck:Date.now()+3600000,updateInfo:{version:next,notes:'',windowsUpdater:1,ready:true}};
  const event=()=>({addListener(fn){this.fire=fn}});
  const local={get:async()=>structuredClone(state),set:async x=>Object.assign(state,x)};
  const runtime={
    getURL:name=>origin+name,getPlatformInfo:async()=>({os}),getManifest:()=>({version}),
    onStartup:event(),onInstalled:event(),onMessage:event(),reload(){calls.reload++},
    async sendNativeMessage(name,message){
      assert.equal(name,host);
      assert.equal(message.version,version);
      if(message.op==='probe'){calls.probe++;return mock.probe()}
      assert.equal(message.op,'apply');
      assert.equal(message.binding,binding);
      for(const field of ['header','signature','files'])assert.equal(message[field],mock.release[field]);
      calls.apply++;
      return {ok:true,version:next};
    },
    sendMessage(msg){
      return new Promise(reply=>runtime.onMessage.fire(msg,{id:extensionId,url:origin+'panel.html'},reply));
    }
  };
  const notifications={onButtonClicked:event(),onClicked:event(),async clear(){},async create(){}};
  globalThis.chrome={runtime,storage:{local,onChanged:event()},notifications,tabs:{create:async()=>{calls.tabs++}},
    alarms:{onAlarm:event(),get:async()=>null,create:async()=>{}},action:{setBadgeText(){},setBadgeBackgroundColor(){}}};
  const nodes={};
  globalThis.document={querySelectorAll:()=>[],getElementById:id=>nodes[id]??={querySelector:()=>({}),scrollIntoView(){}},
    createElement:()=>({click(){calls.download++}})};
  globalThis.location={hash:''};
  t.after(()=>{delete globalThis.chrome;delete globalThis.document;delete globalThis.location});
  t.mock.method(globalThis,'fetch',async url=>{
    if(url===origin+'install-id.json'){calls.read++;return mock.read()}
    calls.remote++;
    const part=new URL(url).searchParams.get('part');
    if(part==='files')mock.onFiles?.();
    return Response.json(part?{[part]:mock.release[part]}:{header:mock.release.header,signature:mock.release.signature});
  });
  await load('extension/updater.js');
  await load('extension/upgrade-ui.js');
  await tick();
  const send=action=>runtime.sendMessage({type:'update',action,version:next});
  return {mock,calls,nodes,send,notifications,state,release};
}

for(const os of ['win','mac'])test(os+' bound panel -> signed update -> two probes -> one apply and reload',async t=>{
  const {calls,nodes,state,send}=await start(t,os);
  assert.equal(nodes.upgradeNow.textContent,'立即升级');
  assert.match(nodes.updateSchedule.textContent,os==='win'?/Windows 更新助手已连接/:/Mac 更新助手已连接/);
  assert.equal((await send('check')).ready,true);
  assert(!JSON.stringify([state,await send('state')]).includes(binding));
  const before=calls.probe;
  await nodes.upgradeNow.onclick();
  assert.equal(calls.probe,before+2);
  assert.equal(calls.apply,1);
  assert.equal(calls.download,0);
  assert.equal(state.upgradeTarget,next);
  await wait(170);
  assert.equal(calls.reload,1);
});

test('Windows missing receipt ignores stale ready flag, offers verified ZIP and can reconnect locally',async t=>{
  const {mock,nodes,calls,send}=await start(t,'win');
  mock.read=()=>new Response(null,{status:404});
  const probes=calls.probe;
  await nodes.probeAgain.onclick();
  assert.equal(nodes.upgradeNow.textContent,'下载新版 ZIP');
  assert.equal(nodes.windowsHelp.hidden,false);
  assert.equal(calls.probe,probes);
  assert.equal(calls.remote,0);
  // No long-lived object URL in this test.
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>ms===30000?queueMicrotask(fn):undefined);
  await nodes.upgradeNow.onclick();
  assert.equal(calls.download,1);
  assert.equal(calls.apply,0);
  mock.read=()=>Response.json({binding:'bad'});
  assert.equal((await send('helper')).status,'receipt_invalid');
  mock.read=()=>Response.json({binding});
  mock.probe=()=>{throw Error('missing')};
  assert.equal((await send('helper')).status,'host_unreachable');
  mock.probe=()=>({ok:false});
  assert.equal((await send('helper')).status,'probe_rejected');
  mock.probe=()=>({ok:true,version,installedVersion:next,reloadRequired:true});
  await nodes.probeAgain.onclick();
  assert.equal(nodes.upgradeNow.textContent,'查看操作步骤');
  assert.equal((await send('helper')).status,'version_mismatch');
  mock.probe=()=>({ok:true,version});
  await nodes.probeAgain.onclick();
  assert.equal(nodes.upgradeNow.textContent,'立即升级');
  assert.equal(calls.remote,2);
});

test('Windows rejects a mac-only release even with a valid signature, Mac remains backward compatible',async t=>{
  const {mock,send,calls,release}=await start(t,'win');
  mock.release=release(next,{},{windowsUpdater:undefined});
  const result=await send('check');
  assert.equal(result.info.status,'incompatible_release');
  assert.equal(result.ready,false);
  assert.match((await send('apply')).error,/未声明支持 Windows/);
  assert.equal(calls.apply,0);
  assert.equal(publicStatus({os:'mac',status:'ready'},{}).ready,true);
});

test('a different binding after download aborts; view-only notifications never authorize installation',async t=>{
  const {mock,send,calls,notifications,state}=await start(t,'win');
  state.notified=next;
  state.notifiedInstall=false;
  notifications.onButtonClicked.fire('yezhai-new-version',0);
  await tick();
  assert.equal(calls.tabs,1);
  assert.equal(calls.remote,0);
  mock.onFiles=()=>{mock.read=()=>Response.json({binding:crypto.randomUUID()})};
  assert.match((await send('apply')).error,/绑定已变化/);
  assert.equal(calls.apply,0);
  assert.equal(calls.reload,0);
});

test('other platforms never probe; damaged signed downloads never reach the installer',async t=>{
  let reads=0;
  const mode=await detectInstaller(version,{getPlatformInfo:async()=>({os:'linux'})},()=>{reads++});
  assert.equal(mode.status,'manual_platform');
  assert.match(instructions(mode),/手动安装/);
  assert.equal(reads,0);
  const {mock,send,calls}=await start(t,'win');
  mock.release.files+=' ';
  assert.match((await send('apply')).error,/安装包校验失败/);
  assert.equal(calls.apply,0);
});

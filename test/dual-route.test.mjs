import test from 'node:test';
import assert from 'node:assert/strict';
import {login} from '../extension/cloud.js';
import {releaseRequest,extensionId} from '../extension/release.js';
import {routes,primary,site,legacy} from '../extension/routes.js';

test('leased address retires automatically',()=>{
  assert.deepEqual(routes(Date.parse('2027-01-26T16:00:00Z')),[site,legacy]);
});
test('probe before credentials; one browser flow and no replay of a lost exchange',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-24T00:00Z'));
  const redirect='https://test.chromiumapp.org/yezhai';
  let flow=0,exchange=0;
  globalThis.chrome={identity:{getRedirectURL:()=>redirect,launchWebAuthFlow:async({url})=>{
    flow++;assert.equal(new URL(url).origin,site);
    return redirect+'?code=test&state='+new URL(url).searchParams.get('state');
  }}};
  t.after(()=>delete globalThis.chrome);
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(url.endsWith('get-session')){
      assert.equal(init.credentials,'omit');
      if(url.startsWith(primary))throw new TypeError('TLS');
      return Response.json(null);
    }
    assert.equal(url,site+'/api/cloud/exchange');exchange++;throw new TypeError('lost');
  });
  await assert.rejects(login(),/无法连接/);
  assert.equal(flow,1);assert.equal(exchange,1);
});
test('Chrome update GET switches hosts; POST stays on publisher',async t=>{
  globalThis.chrome={runtime:{id:extensionId}};
  t.after(()=>delete globalThis.chrome);
  t.mock.method(Date,'now',()=>Date.parse('2026-12-24T00:00Z'));
  const calls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(new URL(url).origin);
    if(url.startsWith(primary))return new Response(null,{status:503});
    return Response.json({ok:true});
  });
  await releaseRequest();await releaseRequest('?part=zip&version=2.10.0');
  await releaseRequest('',{method:'POST'});
  assert.deepEqual(calls,[primary,site,primary,site,legacy]);
});

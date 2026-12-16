import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseRequest,endpoint,verifyHeader} from '../extension/release.js';

test('version and payload reads recover from intermittent TLS resets, timeouts and 503s',async t=>{
  const waits=[],urls=[];
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{waits.push(ms);queueMicrotask(fn)});
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    urls.push(url);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.credentials,'omit');
    switch(urls.length){
      case 1: case 5: throw new TypeError('Failed to fetch');
      case 2: throw new DOMException('Timeout','TimeoutError');
      case 3: return new Response(null,{status:503});
      default: return Response.json({ok:true});
    }
  });
  assert.deepEqual(await releaseRequest(),{ok:true});
  const part='?part=files&version=2.4.1';
  assert.deepEqual(await releaseRequest(part),{ok:true});
  assert.deepEqual(urls,[endpoint,endpoint,endpoint,endpoint,endpoint+part,endpoint+part]);
  assert.deepEqual(waits,[400,800,1600,400]);
});

test('no repeat on publication, cancellation, invalid signature, malformed JSON or permanent errors',async t=>{
  let calls=0;
  const replies=[new TypeError('lost POST'),new Response(null,{status:409}),new Response(null,{status:403}),
    new Response(null,{status:503,headers:{'Retry-After':'60'}}),new Response('bad'),Response.json({header:'fake',signature:'bad'})];
  t.mock.method(globalThis,'fetch',async()=>{
    const item=replies[calls++];
    if(item instanceof Error)throw item;
    return item;
  });
  await assert.rejects(releaseRequest('',{method:'POST'}),/lost POST/);
  await assert.rejects(releaseRequest('',{signal:AbortSignal.abort()}),{name:'AbortError'});
  await assert.rejects(releaseRequest(),/版本已变更/);
  await assert.rejects(releaseRequest(),/403/);
  await assert.rejects(releaseRequest(),/503/);
  await assert.rejects(releaseRequest(),SyntaxError);
  await assert.rejects(verifyHeader(await releaseRequest()),/签名/);
  assert.equal(calls,6);
});

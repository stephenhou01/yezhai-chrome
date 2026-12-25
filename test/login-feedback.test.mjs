import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
const {login}=await import(pathToFileURL(path.resolve(process.env.EXTENSION_DIR||'extension','cloud.js')));
test('Chrome login distinguishes cancellation, timeout, offline, expired authorization and service errors',async t=>{
 const redirect='https://example.invalid/yezhai';
 const previous=globalThis.chrome;
 t.after(()=>{globalThis.chrome=previous});
 const identity={getRedirectURL:()=>redirect};
 globalThis.chrome={identity};
 const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json(null));
 for(const [reason,msg] of [['The user did not approve access',/取消/],['timed out',/超时/],['page could not be loaded',/无法打开/]]){
   identity.launchWebAuthFlow=async()=>{throw Error(reason)};
   await assert.rejects(login(),msg);
 }
 identity.launchWebAuthFlow=async({url})=>redirect+'?code=test&state='+new URL(url).searchParams.get('state');
 for(const [status,msg] of [[401,/授权已过期/],[408,/超时/],[504,/超时/],[429,/频繁/],[503,/服务暂时不可用/],[0,/无法连接/],[-1,/登录超时/]]){
   fetch.mock.mockImplementation(async url=>{
     if(url.endsWith('/api/auth/get-session'))return Response.json(null);
     if(!status)throw new TypeError('offline');
     if(status===-1)throw new DOMException('aborted','AbortError');
     return new Response('',{status});
   });
   await assert.rejects(login(),msg);
 }
});

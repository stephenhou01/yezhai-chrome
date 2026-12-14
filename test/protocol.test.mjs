import test from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, decrypt } from '../extension/vault.js';
import { shareURL } from '../extension/source.js';
import { authorize, dropbox, DropboxError } from '../extension/dropbox.js';
import { createHash } from 'node:crypto';

test('Dropbox requires a matching redirect, state, offline PKCE and file permissions; errors are safe to show', async t => {
  const original = globalThis.chrome;
  t.after(() => { if (original) globalThis.chrome = original; else delete globalThis.chrome; });
  const redirect = 'https://test.chromiumapp.org/';
  const scopes = 'files.metadata.read files.content.read files.content.write';
  const signal = new AbortController().signal;
  const connect = () => authorize('mock-app',redirect,signal);
  const identity = {};
  globalThis.chrome = {identity};
  let params, result, exchanges = 0;
  t.mock.method(globalThis,'fetch',async (url,{body}) => {
    exchanges++;
    assert.equal(url,'https://api.dropboxapi.com/oauth2/token');
    assert.equal(body.get('client_id'),'mock-app');
    assert.ok(!body.has('client_secret'));
    if (body.get('grant_type') === 'authorization_code') {
      assert.equal(body.get('redirect_uri'),redirect);
      assert.equal(body.get('code'),'private');
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'),params.get('code_challenge'));
    }
    return result();
  });
  const fails = hint => assert.rejects(connect(), e => e instanceof DropboxError && hint.test(e.message) && !e.message.includes('private'));
  for (const [message,hint] of [
    ['The user did not approve access.',/窗口已关闭/],['Authorization page could not be loaded.',/无法加载/],
    ['Cannot create a window.',/无法打开/],['Dropbox private',/未返回有效/]
  ]) {
    identity.launchWebAuthFlow = async () => { throw Error(message); };
    await fails(hint);
  }
  let callback;
  identity.launchWebAuthFlow = async ({url}) => {
    params = new URL(url).searchParams;
    return callback.replace('STATE',params.get('state'));
  };
  for (const [suffix,hint] of [
    ['baidu?state=STATE&code=private',/回调地址/],['?state=bad&code=private',/请求不匹配/],
    ['?state=STATE',/缺少授权码/],['?state=STATE&error=access_denied&code=private',/未获同意/],
    ['?state=STATE&error=invalid_scope',/Permissions/],['?state=STATE&error=unauthorized_client',/Allow public clients/],
    ['?state=STATE&error=private&error_description=private',/未批准/]
  ]) {
    callback = redirect + suffix;
    await fails(hint);
  }
  assert.equal(exchanges,0);
  callback = redirect + '?state=STATE&code=private';
  result = () => Response.json({error:'invalid_grant',error_description:'private'},{status:400});
  await fails(/本次授权码/);
  result = () => { throw new TypeError('private'); };
  await fails(/api.dropboxapi.com/);
  result = () => Response.json({access_token:'private'});
  await fails(/离线授权凭证/);
  result = () => Response.json({refresh_token:'private',scope:'files.metadata.read'});
  await fails(/Permissions/);
  result = () => Response.json({refresh_token:'private',scope:scopes});
  const auth = await connect();
  assert.equal(auth.refresh,'private');
  assert.equal(params.get('redirect_uri'),redirect);
  assert.equal(params.get('scope'),scopes);
  assert.equal(params.get('token_access_type'),'offline');
  assert.equal(params.get('code_challenge_method'),'S256');
  result = () => Response.json({error:'invalid_grant'},{status:400});
  await assert.rejects(dropbox(auth)(signal),{name:'AuthorizationError',message:'Dropbox 授权已失效，请重新授权。'});
});

test('links strip credentials, common secret parameters and token fragments', () => {
  const raw = 'https://name:pass@test.invalid/book?id=23&access_token=secret&code=temp#id_token=jwt';
  assert.equal(shareURL(raw),'https://test.invalid/book?id=23');
});
import { ask, defaults, checkProvider, promptFor } from '../extension/ai.js';

const config = { ...defaults, allowed:true, bailianKey:'sk-sp-test', openaiKey:'sk-test' };
const request = { config, provider:'bailian', question:'你好', history:[], onText:()=>{} };

test('the encryption nonce is unique; wrong key, changed data and swapped IDs fail authentication', async () => {
  const key = () => crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const original = await key();
  const clip = { question:'一个问题', answer:'文字内容'.repeat(18000) };
  const a = await encrypt(original,'uuid',clip);
  const b = await encrypt(original,'uuid',clip);
  assert.notEqual(a.iv,b.iv);
  assert.deepEqual(await decrypt(original,'uuid',a),clip);
  assert.ok(!JSON.stringify(a).includes(clip.question));
  await assert.rejects(decrypt(await key(),'uuid',a));
  await assert.rejects(decrypt(original,'uuid',{...a,ct:b.ct}));
  await assert.rejects(decrypt(original,'different',a));
});

test('provider guard rejects unapproved plans, mismatched billing keys and locked-out providers', () => {
  for (const change of [{allowed:false},{bailianKey:'sk-test'},{policy:'openai'}]) assert.throws(()=>checkProvider('bailian',{...config,...change}));
  for (const change of [{openaiKey:'sk-sp-test'},{policy:'bailian'}]) assert.throws(()=>checkProvider('openai',{...config,...change}));
});

test('quota failure never invokes a second endpoint', async t => {
  const calls = [];
  t.mock.method(globalThis,'fetch',async url=>{ calls.push(url);return new Response('',{status:429}); });
  await assert.rejects(ask(request),/429/);
  assert.deepEqual(calls,['https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions']);
});

test('selection and screenshot prompts exclude their origin URL; page prompts include only chosen content', () => {
  const url = 'https://test.invalid/private';
  for (const type of ['quote','shot']) assert.ok(!promptFor('问题',{type,url,text:'文字'}).includes(url));
  assert.ok(promptFor('问题',{type:'page',url}).includes('未提供网页正文'));
  assert.ok(promptFor('问题',{type:'page',url,text:'文章'}).includes('文章'));
});

test('OpenAI requires explicit provider, uses Responses, and handles split UTF-8 and SSE frames',async t=>{
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.equal(opts.headers.Authorization,'Bearer sk-test');
    const body = JSON.parse(opts.body);
    assert.equal(body.store,false);
    assert.equal(body.input[0].content[1].type,'input_image');
    const bytes = new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"文字"}\r\n\r\ndata: {"type":"response.completed"}\n\n');
    return new Response(new ReadableStream({start(c){for (const n of bytes) c.enqueue(Uint8Array.of(n)); c.close();}}));
  });
  assert.equal(await ask({...request,provider:'openai',source:{type:'shot',image:'data:image/jpeg;base64,AA=='}}),'文字');
});

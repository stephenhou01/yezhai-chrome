import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { authorize, baiduDrive, testBaidu, upload, uploadTestFile } from '../extension/baidu.js';
import { snapshot, readSnapshot, missingClips, EmptyLibraryError } from '../extension/snapshot.js';
import { md5 } from '../extension/md5.js';
import { defaults, testProvider } from '../extension/ai.js';
import { dropbox } from '../extension/dropbox.js';

const ai = {...defaults, openaiKey:'sk-test', bailianKey:'sk-sp-test', allowed:true};
const auth = {token:'mocktoken', appName:'阅读 备份', expiresAt:Date.now()+60000};
const hash = buffer => createHash('md5').update(buffer).digest('hex');

test('Baidu reads PCS download links without disclosing credentials to CDN nodes', async t=>{
  const body=Buffer.from('{"items":[]}');
  const file={name:'sync.json',fs_id:123,size:body.length,md5:hash(body)};
  const remote=baiduDrive(auth);
  let dlink,location;
  const downloads=[];
  t.mock.method(globalThis,'fetch',async (input,opts)=>{
    const url=new URL(input);
    if(url.searchParams.get('method')==='filemetas'){
      return Response.json({errno:0,list:[{path:'/apps/'+auth.appName+'/'+file.name,dlink}]});
    }
    assert.equal(url.protocol,'https:');
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.redirect,'manual');
    downloads.push(url);
    if(location && url.hostname==='d.pcs.baidu.com')return new Response(null,{status:302,headers:{location}});
    return new Response(body);
  });
  for(const base of ['https://d.pcs.baidu.com','https://pan.baidu.com','http://d.pcs.baidu.com']){
    dlink=base+'/file/test?sign=a%2Fb%2Bc~d';
    assert.deepEqual(await remote.read(file),{items:[]});
    const url=downloads.pop();
    assert.equal(url.searchParams.get('access_token'),auth.token);
    assert(url.search.includes('sign=a%2Fb%2Bc~d'));
  }
  const cdn='https://bj01.baidupcs.com/file/test?sign=abc';
  location=cdn;
  await remote.read(file);
  assert.deepEqual(downloads.map(u=>u.hostname),['d.pcs.baidu.com','bj01.baidupcs.com']);
  assert.equal(downloads.pop().href,cdn);
  downloads.length=0;
  dlink=cdn;
  await remote.read(file);
  assert.equal(downloads.pop().href,cdn);
  await assert.rejects(remote.read({...file,md5:'bad'}),/文件校验失败/);
  downloads.length=0;
  for(const invalid of ['https://d.pcs.baidu.com.example.invalid/', 'https://user@pan.baidu.com/',
    'https://pan.baidu.com:444/', 'https://other.baidu.com/', 'file:///tmp/file', 'invalid']){
    dlink=invalid;
    await assert.rejects(remote.read(file),/下载地址校验失败/);
  }
  assert.equal(downloads.length,0);
  dlink='https://d.pcs.baidu.com/file/test';
  location='https://cdn.baidupcs.com.evil.invalid/';
  await assert.rejects(remote.read(file),/下载跳转地址无效/);
  assert.equal(downloads.length,1);
});

test('Baidu retries unrecognized links using only a verified sync file and the fixed PCS endpoint',async t=>{
  const body=Buffer.from('{"items":[]}');
  const file={name:'yez-v2-'+'a'.repeat(24)+'-'+crypto.randomUUID()+'.json',fs_id:92,size:body.length,md5:hash(body)};
  const path='/apps/'+auth.appName+'/'+file.name;
  const metadata={path,fs_id:file.fs_id,size:file.size,dlink:'https://unknown.invalid/path?secret=private'};
  const remote=baiduDrive(auth);
  let response,requests=0;
  t.mock.method(globalThis,'fetch',async (input,options)=>{
    const url=new URL(input);
    if(url.searchParams.get('method')==='filemetas')return Response.json({errno:0,list:[metadata]});
    requests++;
    assert.equal(url.origin+url.pathname,'https://d.pcs.baidu.com/rest/2.0/pcs/file');
    assert.deepEqual(Object.fromEntries(url.searchParams),{method:'download',path,access_token:auth.token});
    assert.equal(options.redirect,'manual');
    return response??new Response(body);
  });
  assert.deepEqual(await remote.read(file),{items:[]});
  delete metadata.dlink;
  assert.deepEqual(await remote.read(file),{items:[]});
  response=Response.json({error_code:31045,error_msg:'private'},{status:403});
  await assert.rejects(remote.read(file),e=>/备用下载.*31045/.test(e.message)&&!/private|mocktoken/.test(e.message));
  response=new Response(body);
  await assert.rejects(remote.read({...file,md5:'invalid'}),/文件校验失败/);
  for(const patch of [{fs_id:123},{size:2},{path:path+'x'}]){
    Object.assign(metadata,{fs_id:file.fs_id,path,size:file.size},patch);
    await assert.rejects(remote.read(file),/文件信息/);
  }
  assert.equal(requests,4);
});

test('AI checks honor policy, validate keys and never send page data or a generation request to OpenAI', async t => {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    calls.push(url);
    assert.equal(options.redirect,'error');
    if (url.startsWith('https://api.openai.com/')) {
      assert.equal(options.headers.Authorization,'Bearer sk-test');
      assert.equal(options.body,undefined);
      return Response.json({id:ai.openaiModel});
    }
    assert.equal(options.headers.Authorization,'Bearer sk-sp-test');
    assert.deepEqual(JSON.parse(options.body).messages,[{role:'user',content:'只回复 OK'}]);
    return Response.json({choices:[{message:{content:'OK'}}]});
  });
  await assert.rejects(testProvider('openai',{...ai,policy:'bailian'}));
  await assert.rejects(testProvider('bailian',{...ai,allowed:false}));
  await assert.rejects(testProvider('openai',{...ai,openaiKey:'sk-sp-test'}));
  await assert.rejects(testProvider('openai',{...ai,openaiModel:'../responses'}));
  assert.equal(calls.length,0);
  await testProvider('openai',ai);
  await testProvider('bailian',ai);
  assert.deepEqual(calls,['https://api.openai.com/v1/models/'+ai.openaiModel,'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions']);
});

test('storage probes are read-only and reject expired authorization', async t => {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url, options) => {
    const target = new URL(url);
    calls.push(target.pathname);
    if (target.pathname === '/oauth2/token') return Response.json({access_token:'mock',expires_in:3600});
    if (target.hostname === 'api.dropboxapi.com') {
      assert.equal(JSON.parse(options.body).limit,1);
      return Response.json({entries:[]});
    }
    assert.equal(target.searchParams.get('method'),'list');
    assert.equal(target.searchParams.get('dir'),'/apps/阅读 备份');
    assert.equal(options.method,'GET');
    return Response.json({errno:0,list:[]});
  });
  const client = await dropbox({clientId:'client',refresh:'mock'})(new AbortController().signal);
  await client.test();
  await testBaidu(auth);
  await assert.rejects(testBaidu({...auth,expiresAt:0}),{name:'AuthorizationError'});
  assert.deepEqual(calls,['/oauth2/token','/2/files/list_folder','/rest/2.0/xpan/file']);
});

test('a missing Baidu directory only suggests the optional upload test', async t => {
  const methods = [];
  t.mock.method(globalThis,'fetch',async url => {
    methods.push(new URL(url).searchParams.get('method'));
    return Response.json({errno:-9});
  });
  await assert.rejects(testBaidu(auth), /-9.*上传测试文件/);
  assert.deepEqual(methods,['list']);
  await assert.rejects(uploadTestFile(auth), e => /-9/.test(e.message) && !e.message.includes('立即加密备份'));
  assert.deepEqual(methods,['list','precreate']);
});

test('Baidu upload tests write only independent random files, not restorable backups', async t => {
  const files = new Map();
  t.mock.method(globalThis,'fetch',async (url,{body}) => {
    const params = new URL(url).searchParams;
    switch (params.get('method')) {
      case 'precreate':
        assert.equal(body.get('rtype'),'1');
        assert.equal(body.get('size'),'1024');
        return Response.json({errno:0,uploadid:'probe',block_list:[0]});
      case 'locateupload': return Response.json({servers:[{server:'https://c.pcs.baidu.com'}]});
      case 'upload': {
        const file = body.get('file');
        assert.match(file.name,/^yez-test-[0-9a-f-]{36}\.bin$/);
        assert.equal(file.size,1024);
        assert.equal(params.get('path'),`/apps/${auth.appName}/${file.name}`);
        const bytes = Buffer.from(await file.arrayBuffer());
        assert.ok(!bytes.includes(auth.token));
        files.set(file.name,bytes);
        return Response.json({md5:hash(bytes)});
      }
      case 'create':
        assert.equal(body.get('rtype'),'1');
        return Response.json({errno:0,fs_id:42,isdir:0,path:body.get('path'),size:1024});
      default: assert.fail('Unexpected API call');
    }
  });
  const a = await uploadTestFile(auth), b = await uploadTestFile(auth);
  assert.notEqual(a,b);
  assert.notDeepEqual(files.get(a),files.get(b));
  assert.equal(files.size,2);
  await assert.rejects(readSnapshot({},new Blob([files.get(a)])),/无法打开备份/);
});

test('Baidu implicit grant checks state, exact redirect and netdisk scope without a client secret', async t => {
  const redirect = 'https://test.invalid/baidu';
  const original = globalThis.chrome;
  t.after(() => { if (original) globalThis.chrome = original; else delete globalThis.chrome; });
  let bad = '';
  globalThis.chrome = {identity:{launchWebAuthFlow:async ({url}) => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('response_type'),'token');
    assert.equal(params.get('client_secret'),null);
    assert.equal(params.get('redirect_uri'),redirect);
    return (bad === 'uri' ? redirect+'-other' : redirect) + '#' + new URLSearchParams({
      access_token:auth.token, state:bad === 'state' ? 'fake' : params.get('state'),
      expires_in:bad === 'ttl' ? 0 : 300, scope:bad === 'scope' ? 'basic' : 'basic netdisk'
    });
  }}};
  const grant = () => authorize('mockappkey',auth.appName,redirect);
  assert.equal((await grant()).token,auth.token);
  for (bad of ['uri','state','ttl','scope']) await assert.rejects(grant(),/校验失败/);
  await assert.rejects(authorize('mockappkey','../bad',redirect));
});

test('Baidu distinguishes Chrome interruptions and verified OAuth errors without exposing credentials', async t => {
  const redirect = 'https://test.invalid/baidu';
  const original = globalThis.chrome;
  t.after(() => { if (original) globalThis.chrome = original; else delete globalThis.chrome; });
  const grant = () => authorize('mockappkey',auth.appName,redirect);
  const identity = {};
  globalThis.chrome = {identity};
  for (const [message, hint] of [
    ['The user did not approve access.',/授权窗口已关闭/],
    ['Authorization page could not be loaded.',/无法加载/],
    ['Cannot create a window.',/无法打开/],
    ['failed at ' + redirect + '#access_token=private',/未返回有效/]
  ]) {
    identity.launchWebAuthFlow = async () => { throw Error(message); };
    await assert.rejects(grant(), e => hint.test(e.message) && !e.message.includes('private'));
  }
  for (const [error, hint] of [
    ['redirect_uri_mismatch',/回调地址/], ['invalid_client',/AppKey/], ['invalid_scope',/网盘权限/],
    ['access_denied',/被拒绝/], ['private',/未批准/]
  ]) {
    identity.launchWebAuthFlow = async ({url}) => {
      const state = new URL(url).searchParams.get('state');
      return `${redirect}?state=${state}&error=${error}&error_description=private#access_token=private&expires_in=300&scope=basic+netdisk`;
    };
    await assert.rejects(grant(), e => hint.test(e.message) && !e.message.includes('private'));
  }
  identity.launchWebAuthFlow = async () => redirect + '#state=wrong&error=invalid_client';
  await assert.rejects(grant(), /请求标识不匹配/);
});

test('snapshots are independent, authenticated, restricted to text and deduplicated across new IDs', async () => {
  const clip = {question:'我的问题',answer:'我的答案',time:1,model:'手动录入',quote:'原文'};
  const key = () => crypto.subtle.generateKey({name:'AES-GCM', length:256},false,['encrypt','decrypt']);
  const original = await key();
  const vault = {cloudKey:async () => original, clips:async () => [{...clip,id:'old',image:'screenshot',token:'not-included'}]};
  const a = await snapshot(vault), b = await snapshot(vault);
  assert.notEqual(a.name,b.name);
  const raw = await a.file.text();
  assert.notEqual(raw,await b.file.text());
  assert.ok(!raw.includes(clip.answer));
  const result = await readSnapshot(vault,a.file);
  assert.deepEqual(JSON.parse(JSON.stringify(result.clips)),[clip]);
  assert.equal(missingClips(result.clips,[{...clip,id:'new'}]).length,0);
  assert.equal(missingClips(result.clips,[]).length,1);
  await assert.rejects(readSnapshot({cloudKey:key},a.file));
  const edited = JSON.parse(raw);
  edited.box.ct = (edited.box.ct[0] === 'A' ? 'B' : 'A') + edited.box.ct.slice(1);
  await assert.rejects(readSnapshot(vault,new Blob([JSON.stringify(edited)])));
  await assert.rejects(readSnapshot(vault,{size:33*1024*1024}));
  await assert.rejects(snapshot({...vault,clips:async()=>[]}),EmptyLibraryError);
});

test('MD5 matches Node at padding boundaries and on 4 MiB ciphertext parts', () => {
  for (const length of [0,1,55,56,63,64,65,4194304]) {
    const data = Buffer.alloc(length,0xf0);
    assert.equal(md5(data),hash(data));
  }
});

test('Baidu multipart upload uses dynamic HTTPS, ordered hashes and no overwrites', async t => {
  const file = new Blob([new Uint8Array(4194304),'tail']);
  const name = 'yez-unique.json';
  const path = `/apps/${auth.appName}/${name}`;
  const methods = [];
  const parts = [hash(Buffer.alloc(4194304)),hash('tail')];
  t.mock.method(globalThis,'fetch',async (url,{body,redirect,credentials}) => {
    const {searchParams:p, hostname} = new URL(url);
    assert.equal(redirect,'error');
    assert.equal(credentials,'omit');
    assert.equal(p.get('access_token'),auth.token);
    const method = p.get('method');
    methods.push(method);
    if (method === 'locateupload') {
      assert.equal(p.get('uploadid'),'up');
      assert.equal(p.get('path'),path);
      return Response.json({servers:[{server:'https://c3.pcs.baidu.com'}]});
    }
    if (method === 'upload') {
      assert.equal(hostname,'c3.pcs.baidu.com');
      const md5 = hash(Buffer.from(await body.get('file').arrayBuffer()));
      assert.equal(md5,parts[p.get('partseq')]);
      return Response.json({md5});
    }
    assert.equal(body.get('path'),path);
    assert.equal(body.get('rtype'),'1');
    assert.deepEqual(JSON.parse(body.get('block_list')),parts);
    if (method === 'precreate') return Response.json({errno:0,uploadid:'up',block_list:[0,1]});
    return Response.json({errno:0,path,size:file.size,fs_id:123,isdir:0});
  });
  assert.equal(await upload(auth,{file,name}),name);
  assert.deepEqual(methods,['precreate','locateupload','upload','upload','create']);
});

test('untrusted upload nodes, mismatched checksums and access errors never finalize files',async t=>{
  const file = new Blob(['ciphertext']);
  const name = 'backup.json';
  let failure;
  t.mock.method(globalThis,'fetch',async url=>{
    const target = new URL(url);
    switch(target.searchParams.get('method')) {
      case 'precreate': return Response.json(failure === 'token' ? {errno:111} : {errno:0,block_list:[],uploadid:'up'});
      case 'locateupload': return Response.json({servers:[{server:failure === 'host' ? 'https://c.pcs.baidu.com.evil.invalid' : 'https://c.pcs.baidu.com'}]});
      case 'upload': assert.equal(target.hostname,'c.pcs.baidu.com'); return Response.json({md5:'incorrect'});
      default: assert.fail('unexpected file creation');
    }
  });
  failure = 'token'; await assert.rejects(upload(auth,{file,name}),{name:'AuthorizationError'});
  failure = 'host'; await assert.rejects(upload(auth,{file,name}),/上传节点/);
  failure = 'checksum'; await assert.rejects(upload(auth,{file,name}),/校验失败/);
});

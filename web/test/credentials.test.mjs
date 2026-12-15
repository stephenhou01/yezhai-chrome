import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {handle} from '../lib/cloud.mjs';
import {seal,unseal} from '../lib/credentials.mjs';
process.env.YEZHAI_VAULT_KEY_V1=randomBytes(32).toString('hex');

test('different nonces and binding to account, provider and revision',()=>{
  const owner=randomUUID(),provider='openai',revision=randomUUID(),data={key:'fixture'};
  const sealed=seal(owner,provider,revision,data);
  const row={provider,revision,sealed};
  assert.notEqual(seal(owner,provider,revision,data),sealed);
  assert.deepEqual(unseal(owner,row),data);
  assert.throws(()=>unseal(randomUUID(),row));
  assert.throws(()=>unseal(owner,{...row,revision:randomUUID()}));
  assert.throws(()=>unseal(owner,{...row,provider:'dropbox'}));
  assert.throws(()=>unseal(owner,{...row,sealed:sealed.slice(0,-5)+'abcde'}));
});

test('two computers use four sealed integrations, isolated from other accounts and snapshots',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(`CREATE SCHEMA neon_auth;
    CREATE TABLE neon_auth."user"(id uuid PRIMARY KEY,email text,"emailVerified" boolean,banned boolean);
    CREATE TABLE neon_auth.session(id uuid PRIMARY KEY,"userId" uuid,"expiresAt" timestamptz);`);
  await db.exec(await readFile(new URL('../schema.sql',import.meta.url),'utf8'));
  const sql=(strings,...values)=>db.query(strings.reduce((s,v,i)=>s+(i?'$'+i:'')+v,''),values).then(r=>r.rows);
  const alice=randomUUID(),bob=randomUUID();
  async function device(owner){
    const sid=randomUUID(),token=randomBytes(32).toString('base64url');
    await sql`INSERT INTO neon_auth."user" VALUES(${owner},'fixture@example.invalid',true,false) ON CONFLICT DO NOTHING`;
    await sql`INSERT INTO neon_auth.session VALUES(${sid},${owner},now()+interval '1 hour')`;
    await sql`INSERT INTO yz_device(owner,session_id,secret_hash,expires_at)
      VALUES(${owner},${sid},${createHash('sha256').update(token).digest('base64url')},now()+interval '1 hour')`;
    return {token,sid,owner};
  }
  const a=await device(alice),next=await device(alice),b=await device(bob);
  async function call(device,action,input={},status=200,web=false){
    const headers={'Content-Type':'application/json',Origin:'https://local.test'};
    if(!web)headers.Authorization='Bearer '+device.token;
    const res=await handle(new Request('https://local.test/api/cloud/'+action,{method:'POST',headers,body:JSON.stringify(input)}),
      action,sql,async()=>({user:{id:device.owner,emailVerified:true},session:{id:device.sid}}));
    assert.equal(res.status,status,action+' '+input.provider+' '+input.op);
    const content=await res.text();
    assert(!/private-test|test-refresh-token|test-app-secret|test-access-token/.test(content));
    return res.headers.get('content-type')?.includes('ndjson')?content:JSON.parse(content);
  }
  const ai={openaiModel:'gpt-5',bailianModel:'qwen',policy:'prefer',allowed:true};
  const keys={openai:{...ai,key:'sk-private-test-1234'},bailian:{...ai,key:'sk-sp-private-test-1234'},
    dropbox:{clientId:'testapp',refresh:'test-refresh-token'},
    baidu:{clientId:'testapp',token:'test-access-token',expiresAt:Date.now()+300000,appName:'资料',sync:true}};
  for(const [provider,data] of Object.entries(keys))await call(a,'host',{provider,data,revision:null});
  const list=async device=>(await call(device,'connections')).connections;
  const records=await list(next);
  assert.equal(records.length,4);
  assert.equal((await list(b)).length,0);
  const ref=provider=>({provider,revision:records.find(r=>r.provider===provider).revision});
  assert.equal(records.find(c=>c.provider==='openai').mask,'••••1234');
  assert(!JSON.stringify(await sql`SELECT * FROM yz_credential`).includes('private-test'));
  assert.equal((await call(next,'status')).config,undefined);
  assert.deepEqual(await call(next,'backups'),[]);
  await call(b,'gateway',{...ref('openai'),op:'test',model:'gpt-5'},409);
  await call(b,'unhost',ref('baidu'),409);
  await call(a,'gateway',{...ref('openai'),op:'test',model:'gpt-5'},403,true);
  await call(a,'host',{...ref('openai'),data:keys.bailian},400);
  await call(a,'host',{...ref('openai'),revision:null,data:keys.openai},409);
  await call(a,'gateway',{...ref('dropbox'),op:'read',file:{name:'other.json',size:2}},400);
  const requests=[];
  let remoteNote;
  let refresh=0;
  t.mock.method(globalThis,'fetch',async (uri,opts)=>{
    const url=new URL(uri);
    requests.push(url.hostname);
    switch(url.hostname){
      case 'api.openai.com':
        assert.equal(opts.headers.Authorization,'Bearer '+keys.openai.key);
        if(url.pathname==='/v1/models')return Response.json({data:[{id:'gpt-5.4-mini',owner:'private-test'}]});
        if(url.pathname==='/v1/responses'){
          const body=JSON.parse(opts.body);
          assert.equal(body.max_output_tokens,2048);
          assert.equal(body.reasoning.effort,'medium');
          return Response.json({output:[{content:[{text:'hello'}]}],usage:{input_tokens:80,output_tokens:40}});
        }
        return Response.json({id:'gpt-5'});
      case 'token-plan.cn-beijing.maas.aliyuncs.com':
        assert.equal(opts.headers.Authorization,'Bearer '+keys.bailian.key);
        return Response.json({choices:[{message:{content:'OK'}}]});
      case 'content.dropboxapi.com':
        if(url.pathname.endsWith('/upload')){
          remoteNote=JSON.parse(opts.body);
          return Response.json({rev:'abc'});
        }
        return Response.json(remoteNote);
      case 'api.dropboxapi.com':
        if(url.pathname==='/oauth2/token'){
          assert.equal(opts.body.get('refresh_token'),keys.dropbox.refresh);
          return Response.json({access_token:'test-access-token',expires_in:3600});
        }
        assert.equal(opts.headers.Authorization,'Bearer test-access-token');
        return Response.json({entries:[],has_more:false});
      case 'openapi.baidu.com':
        assert.equal(opts.body.get('client_secret'),'test-app-secret');
        if(opts.body.has('code'))return Response.json({access_token:'test-access-token',refresh_token:'test-refresh-token',expires_in:120});
        assert.equal(opts.body.get('refresh_token'),'test-refresh-token');
        refresh++;
        return Response.json({access_token:'test-access-token2',refresh_token:'test-refresh-token2',expires_in:3600});
      case 'pan.baidu.com':
        assert.equal(url.searchParams.get('access_token'),refresh?'test-access-token2':'test-access-token');
        return Response.json({errno:0,list:[]});
      default:throw Error('unknown host');
    }
  });
  for(const provider of Object.keys(keys))await call(next,'gateway',{...ref(provider),op:'test',model:ai[provider+'Model']});
  const prefs={...ai,openaiModel:'gpt-5.4-mini',maxOutputTokens:2048,reasoningEffort:'medium'};
  await call(a,'config',{prefs});
  const remote=(await call(next,'connections')).config.prefs;
  assert.equal(remote.maxOutputTokens,2048);
  assert.equal(remote.reasoningEffort,'medium');
  assert.equal((await call(b,'connections')).config,undefined);
  assert.deepEqual((await call(next,'gateway',{...ref('openai'),op:'models'})).models,['gpt-5.4-mini']);
  const query={...ref('openai'),op:'ask',model:remote.openaiModel,question:'hi',history:[],
    maxOutputTokens:remote.maxOutputTokens,reasoningEffort:remote.reasoningEffort};
  await call(next,'gateway',{...query,maxOutputTokens:1},400);
  await call(next,'gateway',{...query,reasoningEffort:'invalid'},400);
  const stream=await call(next,'gateway',query);
  assert.match(stream,/"output":40/);
  assert.match(stream,/hello/);assert.match(stream,/"done":true/);
  for(const provider of ['dropbox','baidu'])assert.deepEqual(await call(next,'gateway',{...ref(provider),op:'list'}),{files:[]});
  const scope=createHash('sha256').update(alice).digest('hex').slice(0,24);
  const name='yez-notes-v1-'+scope+'-'+randomUUID()+'.json';
  const note={title:'课堂',text:'笔记',pinned:true,id:randomUUID(),stamp:Date.now()+'-'+randomUUID()};
  const payload={format:'yezhai-notes-v1',scope,items:[{...note,secret:'never'}]};
  const write={...ref('dropbox'),op:'write',name,data:payload,notes:true};
  await call(next,'gateway',{...write,notes:false},400);
  await call(next,'gateway',write);
  assert.equal(remoteNote.items[0].secret,undefined);
  const read=await call(next,'gateway',{...ref('dropbox'),notes:true,op:'read',file:{name,rev:'abc',size:200}});
  assert.equal(read.items[0].text,note.text);
  assert.equal(read.format,payload.format);
  await call(a,'host',{...ref('baidu'),data:{...keys.baidu,code:'test-code',clientSecret:'test-app-secret'}});
  await call(next,'gateway',{...ref('baidu'),op:'list'},409);
  const fresh=(await list(next)).find(c=>c.provider==='baidu');
  assert(fresh.renewable);
  await call(next,'gateway',{...fresh,op:'test'});
  await call(next,'gateway',{...fresh,op:'test'});
  assert.equal(refresh,1);
  await call(a,'unhost',ref('openai'),200,true);
  await call(next,'gateway',{...ref('openai'),op:'test',model:'gpt-5'},409);
  await sql`DELETE FROM neon_auth.session WHERE id=${next.sid}`;
  await call(next,'gateway',{...ref('dropbox'),op:'test'},401);
  assert.equal(requests.filter(h=>h==='api.dropboxapi.com').length,3);
  assert(requests.length>8);
});

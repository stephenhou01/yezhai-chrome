import {createHash,randomUUID} from 'node:crypto';
import {getGrant,isAI,json,changed,manage,describe} from './credentials.mjs';
import {BadInput,check,uuid,batch,outputOptions,noteBatch} from './validate.mjs';
import {ask,testProvider,listModels,validModel} from './shared/ai.js';
import {dropbox} from './shared/dropbox.js';
import {testBaidu,baiduDrive,upload,uploadTestFile} from './shared/baidu.js';

const unavailable=()=>json({error:'托管服务请求失败，请检查授权、模型、额度或网络。'},502);
const modelName=s=>typeof s==='string' && /^[\w.:/-]{1,128}$/.test(s) && !s.includes('..') && !s.startsWith('sk-');
function aiRequest({provider,op,model,question,source,history,maxOutputTokens,reasoningEffort},grant,signal) {
  const config={policy:provider,allowed:grant.allowed,[provider+'Model']:model,[provider+'Key']:grant.key};
  if(op==='models'&&provider==='openai')return listModels(config).then(models=>json({models}));
  check(provider==='openai'?validModel(model):modelName(model));
  if(op==='test')return testProvider(provider,config).then(message=>json({message}));
  if(provider==='openai')Object.assign(config,outputOptions({openaiModel:model,maxOutputTokens,reasoningEffort}));
  check(op==='ask' && typeof question==='string' && question.length<=16000);
  check(Array.isArray(history) && history.length<=6 && history.every(m=>
    m && ['user','assistant'].includes(m.role) && typeof m.content==='string'));
  if(source){
    check(['page','quote','shot'].includes(source.type));
    check([source.text,source.url].every(v=>v==null || typeof v==='string'));
    if(source.image)check(source.type==='shot' && typeof source.image==='string' &&
      /^data:image\/(?:png|jpeg);base64,[a-zA-Z0-9+/=]+$/.test(source.image));
  }
  const abort=new AbortController();
  const stream=new ReadableStream({
    async start(controller){
      const encoder=new TextEncoder();
      let sent=0,info;
      const send=frame=>{if(!abort.signal.aborted)controller.enqueue(encoder.encode(JSON.stringify(frame)+'\n'))};
      try{
        await ask({config,provider,question,source,history:history.map(({role,content})=>({role,content})),
          signal:AbortSignal.any([signal,abort.signal,AbortSignal.timeout(120000)]),
          onInfo:value=>{info=value},onText:text=>{send({delta:text.slice(sent)});sent=text.length}});
        send({done:true,info});
      } catch {send({error:true})}
      finally {if(!abort.signal.aborted)controller.close()}
    },
    cancel(){abort.abort()}
  });
  return new Response(stream,{headers:{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'private, no-store, no-transform'}});
}

// Do not accept a URL, headers, folder, overwrite mode or arbitrary file payload.
function clips(items) {
  check(Array.isArray(items) && items.length>0 && items.length<=100);
  const output=[];
  for(let i=0;i<items.length;i+=20){
    for(const {id,body,deleted} of batch(items.slice(i,i+20)))
      output.push(deleted?{id,deleted:true}:{id,...body});
  }
  return output;
}
async function driveRequest(user,{provider,op,file,name,data,notes=false},grant,signal){
  const baidu=provider==='baidu';
  const scope=createHash('sha256').update(user).digest('hex').slice(0,24);
  check(typeof notes==='boolean');
  const prefix=(notes?'yez-notes-v1-':'yez-v2-')+scope+'-';
  const format=notes?'yezhai-notes-v1':'yezhai-sync-v2';
  const sanitize=notes?items=>noteBatch(items,100):clips;
  const valid=n=>typeof n==='string' && n.startsWith(prefix) && n.endsWith('.json') && uuid(n.slice(prefix.length,-5));
  if(baidu && op==='test'){await testBaidu(grant);return json({ok:true})}
  if(baidu && op==='test-upload')return json({name:await uploadTestFile(grant)});
  if(baidu && op==='backup'){
    check(Array.isArray(data?.clips) && data.clips.length>0 && data.clips.length<=30000);
    const time=Date.now(),list=[];
    for(let i=0;i<data.clips.length;i+=100){
      const rows=clips(data.clips.slice(i,i+100).map(c=>({...c,id:randomUUID()})));
      for(const {id,...item} of rows){check(!item.deleted);list.push(item)}
    }
    const blob=new Blob([JSON.stringify({format:'yezhai-backup-v2',time,clips:list})],{type:'application/json'});
    return json({name:await upload(grant,{name:'yez-backup-'+time+'-'+randomUUID()+'.json',file:blob})});
  }
  check(['list','read','write','test'].includes(op));
  if(op==='read') check(valid(file?.name) && Number.isSafeInteger(file.size) && file.size>0 && file.size<=4100000);
  if(op==='write')check(valid(name) && data?.scope===scope && data.format===format);
  const remote=baidu?baiduDrive(grant):await dropbox(grant,grant.persist)(signal);
  if(op==='test'){await remote.test();return json({ok:true})}
  if(op==='list'){
    const files=await remote.list(prefix);
    return json({files:files.filter(f=>valid(f.name)).map(({name,size,rev,fs_id,md5})=>({name,size,rev,fs_id,md5}))});
  }
  if(op==='read'){
    if(baidu)check(/^\d{1,22}$/.test(String(file.fs_id)));
    else check(typeof file.rev==='string' && /^[a-z0-9]{1,128}$/i.test(file.rev));
    const record=await remote.read(file);
    check(record?.format===format && record.scope===scope);
    return json({format,scope,items:sanitize(record.items)});
  }
  await remote.write(name,{format,scope,items:sanitize(data.items)});
  return json({ok:true});
}

export async function gateway(sql,user,device,action,input,signal){
  try {
    if(action==='connections'){
      const [config]=device?await sql`SELECT prefs,version FROM yz_config WHERE owner=${user}`:[];
      return json({connections:await describe(sql,user),config});
    }
    if(action==='unhost')return await manage(sql,user,input,true);
    if(!device)return json({error:'需要有效的插件会话。'},403);
    if(action==='host')return await manage(sql,user,input,false);
    const grant=await getGrant(sql,user,input);
    if(!grant)return changed();
    return isAI(input.provider)?await aiRequest(input,grant,signal):await driveRequest(user,input,grant,signal);
  } catch(e) {
    if(e instanceof BadInput)return json({error:'请求参数或托管配置无效。'},400);
    if(e.name==='AuthorizationError')return json({error:'网盘授权已失效，请在账号中更新托管授权。'},424);
    // Never forward upstream error bodies, URLs or stack traces.
    return unavailable();
  }
}

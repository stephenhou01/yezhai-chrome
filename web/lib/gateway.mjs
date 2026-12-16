import {reserve} from './meter.mjs';
import {denied} from './team.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {getGrant,isAI,json,changed,manage,describe} from './credentials.mjs';
import {BadInput,check,uuid,batch,outputOptions,noteBatch} from './validate.mjs';
import {ask,testProvider,listModels,validModel} from './shared/ai.js';
import {dropbox} from './shared/dropbox.js';
import {testBaidu,baiduDrive,upload,uploadTestFile} from './shared/baidu.js';

const unavailable=()=>json({error:'托管服务请求失败，请检查授权、模型、额度或网络。'},502);
const modelName=s=>typeof s==='string' && /^[\w.:/-]{1,128}$/.test(s) && !s.includes('..') && !s.startsWith('sk-');
async function aiRequest(input,grant,signal,sql,member) {
  const {provider,op,model,question,source,history,maxOutputTokens,reasoningEffort}=input;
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
  if(member&&provider==='bailian')config.maxOutputTokens=config.sharedOutput=member.output;
  const settle=member?await reserve(sql,member,input,config):null;
  if(member&&!settle)return json({error:'共享额度不足或权限已更新，请查看账号用量或联系主账号。'},429);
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
        if(settle)await settle(info?.usage);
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

// Opaque per-membership bindings prevent a change of drive from inheriting consent.
const binding=(m,row)=>createHash('sha256').update([m.binding,row.provider,row.revision].join(':')).digest('hex');
async function offers(sql,m){
  const result={id:m.binding,shares:m.shares,paused:m.disabled,services:[]};
  if(m.disabled)return result;
  const rows=await sql`SELECT provider,revision FROM yz_credential WHERE owner=${m.owner}`;
  // Share capabilities only. Never return the owner's preferences or credential metadata.
  for(const row of rows){
    const {provider}=row;
    if(m.shares[provider]!==true)continue;
    const service={provider,revision:m.version};
    if(provider==='openai'){
      if(m.model)service.model=m.model;
      service.maxOutputTokens=m.output;
    }
    if(!isAI(provider))service.binding=binding(m,row);
    result.services.push(service);
  }
  return result;
}

// Only send this member's committed Neon rows. No client-provided path, body or cursor.
async function mirror(sql,m,provider,notes,key,grant,signal){
  const user=m.member,lease=randomUUID();
  const [claim]=await sql`INSERT INTO yz_mirror(member,provider,notes,binding,lease,busy_until)
    SELECT member,${provider},${notes},${key},${lease},now()+interval '3 minutes' FROM yz_member
    WHERE member=${user} AND version=${m.version} AND NOT paused
    ON CONFLICT(member,provider,notes) DO UPDATE SET binding=excluded.binding,
      cursor_rev=CASE WHEN yz_mirror.binding=excluded.binding THEN yz_mirror.cursor_rev ELSE 0 END,
      lease=excluded.lease,busy_until=excluded.busy_until
    WHERE yz_mirror.busy_until IS NULL OR yz_mirror.busy_until<now()
    RETURNING cursor_rev::text AS cursor`;
  if(!claim)return changed();
  let cursor=claim.cursor;
  try{
    const rows=notes?
      await sql`SELECT rev::text AS cursor,body FROM yz_note WHERE owner=${user} AND rev>${cursor} ORDER BY rev LIMIT 8`:
      await sql`SELECT rev::text AS cursor,id,body,deleted FROM yz_clip WHERE owner=${user} AND rev>${cursor} ORDER BY rev LIMIT 8`;
    if(rows.length){
      const scope=createHash('sha256').update(user).digest('hex').slice(0,24);
      const name=(notes?'yez-notes-v1-':'yez-v2-')+scope+'-'+randomUUID()+'.json';
      const items=rows.map(({id,body,deleted})=>notes?body:deleted?{id,deleted:true}:{...body,id});
      await driveRequest(user,{provider,notes,op:'write',name,data:{scope,items,
        format:notes?'yezhai-notes-v1':'yezhai-sync-v2'}},grant,signal);
      cursor=rows.at(-1).cursor;
    }
    return json({more:rows.length===8,...(notes?{}:{after:cursor})});
  }finally{
    await sql`UPDATE yz_mirror SET cursor_rev=${cursor},busy_until=NULL,lease=NULL WHERE member=${user} AND lease=${lease}`;
  }
}
async function delegated(sql,m,input,signal){
  const {provider,op,revision,notes}=input;
  if(!m||m.disabled||revision!==m.version)return denied();
  if(isAI(provider)){
    if(m.shares[provider]!==true||op!=='ask'||(provider==='openai'&&m.model&&input.model!==m.model))return denied();
  }else if(!['baidu','dropbox'].includes(provider)||m.shares[provider]!==true||op!=='mirror'||typeof notes!=='boolean')return denied();
  const [row]=await sql`SELECT provider,revision FROM yz_credential WHERE owner=${m.owner} AND provider=${provider}`;
  if(!row||(!isAI(provider)&&input.binding!==binding(m,row)))return denied();
  const grant=await getGrant(sql,m.owner,row);
  if(!grant)return changed();
  if(!isAI(provider))return mirror(sql,m,provider,notes,input.binding,grant,signal);
  if(provider==='openai'){
    if(!Number.isSafeInteger(input.maxOutputTokens)||input.maxOutputTokens>m.output)return denied();
    input={...input,maxOutputTokens:Math.min(input.maxOutputTokens,grant.maxOutputTokens??4096)};
  }
  return aiRequest(input,grant,signal,sql,m);
}

export async function gateway(sql,user,device,action,input,signal,member){
  try {
    if(input.delegated===true)return device&&action==='gateway'?await delegated(sql,member,input,signal):denied();
    if(action==='connections'){
      const [config]=device?await sql`SELECT prefs,version FROM yz_config WHERE owner=${user}`:[];
      return json({connections:await describe(sql,user),config,sharing:device&&member?await offers(sql,member):undefined});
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

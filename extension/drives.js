import {clean,pending,record,mark} from './store.js';
import {cleanNote} from './note-data.js';

// Both providers store append-only batches. A deletion marker always wins,
// including when an older device uploads a stale copy after the deletion.
export async function syncDrive(store,cloud,binding) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(store.owner));
  const scope=Array.from(new Uint8Array(digest).slice(0,12),b=>b.toString(16).padStart(2,'0')).join('');
  const prefix=(store.notes?'yez-notes-v1-':'yez-v2-')+scope+'-';
  const format=store.notes?'yezhai-notes-v1':'yezhai-sync-v2';
  const sanitize=store.notes?cleanNote:clean;
  const key='progress:'+binding;
  const progress=await store.get(key)||{seen:{},marks:{}};
  const files=await cloud.list(prefix);
  let changed=false;
  for(const file of files) {
    if(!file.name.startsWith(prefix) || !/^[0-9a-f-]{36}\.json$/.test(file.name.slice(prefix.length)))continue;
    if(progress.seen[file.name])continue;
    const data=await cloud.read(file);
    if(data?.format!==format || data.scope!==scope || !Array.isArray(data.items) || data.items.length>100)throw Error('网盘同步文件格式错误，已暂停。');
    const items=data.items.map(sanitize);
    await store.merge(items);
    for(const i of items) if(progress.marks[i.id]!=='deleted')record(progress.marks,[i]);
    progress.seen[file.name]=true;
    await store.put(key,progress);
    changed=true;
  }
  const todo=pending(await store.rows(),progress.marks);
  while(todo.length){
    const items=todo.splice(0,100).map(sanitize);
    while(items.length>1 && new Blob([JSON.stringify(items)]).size>3000000)todo.unshift(items.pop());
    const name=prefix+crypto.randomUUID()+'.json';
    await cloud.write(name,{format,scope,items});
    record(progress.marks,items);
    progress.seen[name]=true;
    await store.put(key,progress);
  }
  return changed;
}

// Only use committed receipts for the selected account and drive bindings.
// Deletions participate in the total even though the list hides them.
export async function pendingClips(store,rows,targets){
  const signed=store.owner!=='guest';
  const cloud=signed?await store.get('cloudProgress'):null;
  const checks=await Promise.all(targets.map(async({provider,binding})=>{
    if(!binding)return ()=>false;
    if(provider==='cloud')return item=>cloud?.marks[item.id]===mark(item);
    if(!signed){
      const state=await store.get('progress:'+provider+'-'+binding);
      return item=>state?.marks[item.id]===mark(item);
    }
    const cursor=BigInt(await store.get('neon:'+provider+':'+binding+':clips')||0);
    return item=>{
      if(cloud?.marks[item.id]!==mark(item))return false;
      const rev=Object.hasOwn(cloud.revisions||{},item.id)
        ?cloud.revisions[item.id]:cloud.baseline??cloud.after;
      return !!rev && BigInt(rev)>0n && BigInt(rev)<=cursor;
    };
  }));
  const waiting=new Map();
  for(const item of rows){
    const missing=targets.filter((_,i)=>!checks[i](item)).map(t=>t.label);
    if(missing.length)waiting.set(item.id,missing);
  }
  return waiting;
}

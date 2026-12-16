import {encrypt,decrypt} from './vault.js';
import {shareURL} from './source.js';
import {cleanNote,wins} from './note-data.js';

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function clean(item) {
  if(!uuid.test(item?.id)) throw Error('收藏编号无效。');
  const {id,time,question,answer,model,title,url,quote}=item;
  if(item.deleted===true) return {id,deleted:true};
  if(!Number.isSafeInteger(time) || typeof question!=='string' || typeof answer!=='string' ||
    [model,title,url,quote].some(v=>v!==undefined && typeof v!=='string')) throw Error('收藏内容格式错误。');
  return {id,time,question,answer,model,title,url:url && /^https?:\/\//i.test(url)?shareURL(url):undefined,quote};
}
export const mark=item=>item.stamp || (item.deleted?'deleted':'saved');
export function pending(items,marks={}) {
  return items.filter(i=>marks[i.id]!==mark(i));
}
export function record(marks,items) {
  for(const item of items) marks[item.id]=mark(item);
}
export async function openStore(owner='guest',notes=false) {
  if(owner!=='guest' && !uuid.test(owner)) throw Error('无效的账号。');
  const db=await new Promise((resolve,reject)=>{
    const request=indexedDB.open((notes?'yezhai-notes-v1-':'yezhai-v2-')+owner,1);
    request.onupgradeneeded=()=>{
      request.result.createObjectStore('state');
      request.result.createObjectStore('clips',{keyPath:'id'});
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
  function transaction(name,mode,run) {
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(name,mode);
      const result=run(tx.objectStore(Array.isArray(name)?name[0]:name),tx);
      tx.oncomplete=()=>resolve(result?.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  const get=name=>transaction('state','readonly',s=>s.get(name));
  const put=async(name,value)=>{
    const result=await transaction('state','readwrite',s=>s.put(value,name));
    if(!notes && (name==='cloudProgress'||name.startsWith('progress:')||name.endsWith(':clips')))
      globalThis.document?.dispatchEvent(new Event('clip-progress'));
    return result;
  };
  // Credentials stay local. No user passphrase is required for the device key.
  let key=await get('deviceKey');
  if(!key){
    const generated=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    await transaction('state','readwrite',s=>{
      const req=s.get('deviceKey');
      req.onsuccess=()=>{if(!req.result)s.put(generated,'deviceKey')};
    });
    key=await get('deviceKey');
  }
  // Save all source choices together. Another panel may have saved newer choices.
  async function commitResources(expected,group,choices){
    let stale=false;
    const next=crypto.randomUUID();
    await transaction('state','readwrite',state=>{
      const request=state.get('resourceVersion');
      request.onsuccess=()=>{
        if(request.result!==expected){stale=true;return}
        if(group)state.put(choices,'resources:'+group);
        state.put(group,'lastResources');
        state.put(next,'resourceVersion');
      };
    });
    if(stale)throw Error('其他窗口已更改资源来源，请重新打开侧栏。');
  }
  // The two grants must commit together, including locally encrypted Baidu settings.
  async function commitDrive(provider,binding,on,baidu){
    let keyName,value;
    if(provider==='dropbox'){
      keyName=owner==='guest'?'clip-dropbox':'clip-dropbox:'+binding;
      value=on;
    }else if(baidu.hosted){
      keyName='drive:'+baidu.revision;
      value={sync:on,last:baidu.last};
    }else{
      keyName='private:baidu';
      value=await encrypt(key,'baidu',{...baidu,sync:on});
    }
    await transaction('state','readwrite',state=>{
      state.put(value,keyName);
      state.put(on?binding:null,'grant-'+provider);
    });
  }
  const rows=()=>transaction('clips','readonly',s=>s.getAll());
  // A committed edit and its pending ID must survive a panel closing together.
  const dirty='sync-dirty:';
  async function merge(items,fromCloud=false) {
    if(!items.length)return;
    const data=items.map(notes?cleanNote:clean);
    await transaction(['clips','state'],'readwrite',(s,tx)=>{
      for(const item of data) {
        const req=s.get(item.id);
        req.onsuccess=()=>{
          const current=req.result;
          const replace=notes?wins(item,current):!current||(item.deleted&&!current.deleted);
          if(!replace)return;
          s.put(item);
          if(owner==='guest')return;
          const state=tx.objectStore('state');
          if(!fromCloud)state.put(mark(item),dirty+item.id);
          else if(current)state.delete(dirty+item.id);
        };
      }
    });
  }
  async function changes(tracked){
    // First run after upgrading must also pick up edits from older versions.
    if(!tracked||owner==='guest')return rows();
    const items=[];
    await transaction(['state','clips'],'readonly',(state,tx)=>{
      const keys=state.getAllKeys(IDBKeyRange.bound(dirty,dirty+'~'));
      keys.onsuccess=()=>{
        for(const key of keys.result){
          const req=tx.objectStore('clips').get(key.slice(dirty.length));
          req.onsuccess=()=>items.push(req.result);
        }
      };
    });
    return items;
  }
  async function acknowledge(marks){
    if(owner==='guest')return;
    await transaction('state','readwrite',state=>{
      const cursor=state.openCursor(IDBKeyRange.bound(dirty,dirty+'~'));
      cursor.onsuccess=()=>{
        const entry=cursor.result;
        if(!entry)return;
        // A newer edit made during upload must remain in the queue.
        if(marks[entry.key.slice(dirty.length)]===entry.value)entry.delete();
        entry.continue();
      };
    });
  }
  return {owner,notes,rows,merge,changes,acknowledge,get,put,commitDrive,commitResources,close:()=>db.close(),
    save:(id,data)=>merge([{...data,id}]),
    restore:items=>merge(items.map(i=>({...i,id:crypto.randomUUID()}))),
    clips:async()=> (await rows()).filter(r=>!r.deleted).sort((a,b)=>b.time-a.time),
    async read(name) {
      const box=await get('private:'+name);
      return box?decrypt(key,name,box):null;
    },
    async write(name,data) {await put('private:'+name,data?await encrypt(key,name,data):null)}
  };
}

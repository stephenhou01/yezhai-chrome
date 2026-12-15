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
      const result=run(tx.objectStore(name));
      tx.oncomplete=()=>resolve(result?.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  const get=name=>transaction('state','readonly',s=>s.get(name));
  const put=(name,value)=>transaction('state','readwrite',s=>s.put(value,name));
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
  const rows=()=>transaction('clips','readonly',s=>s.getAll());
  async function merge(items) {
    const data=items.map(notes?cleanNote:clean);
    await transaction('clips','readwrite',s=>{
      for(const item of data) {
        const req=s.get(item.id);
        req.onsuccess=()=>{if(notes?wins(item,req.result):!req.result || item.deleted)s.put(item)};
      }
    });
  }
  return {owner,notes,rows,merge,get,put,close:()=>db.close(),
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

import {clipSize} from './clip-text.js';
import {openStore} from './store.js';
import {shareURL} from './source.js';

const model='网页摘录';
export const isExcerpt=item=>item.model===model&&item.answer===''&&!!item.quote;

// Use the existing bookmark format so older clients, drives and backups keep the source.
export function excerpt(text,tab){
  const quote=text.trim();
  if(!quote||quote.includes('\0'))throw Error('请重新选取文字');
  if(!/^https?:\/\//i.test(tab?.url))throw Error('请在普通网页上收藏');
  const url=shareURL(tab.url),title=tab.title?.trim().slice(0,500)||new URL(url).hostname;
  const question=Array.from(quote.slice(0,180)).slice(0,80).join('').replace(/\s+/g,' ');
  const item={time:Date.now(),model,title,url,quote,question,answer:''};
  if(new Blob([JSON.stringify(item)]).size>320000)throw Error('选文太长，请分段收藏');
  return item;
}

// Resolve the current library even when no side panel is open.
export async function saveExcerpt(text,tab){
  let item;
  try{item=excerpt(text,tab)}catch(e){return {error:e.message}}
  const size=clipSize(item);
  return navigator.locks.request('yezhai-save-excerpt',async()=>{
    const guest=await openStore();
    let store;
    try{
      const session=await guest.read('session');
      store=session?await openStore(session.id):guest;
      const existing=(await store.clips()).find(c=>isExcerpt(c)&&c.url===item.url&&c.quote===item.quote);
      if(existing)return {id:existing.id,duplicate:true,size};
      const id=crypto.randomUUID();
      await store.save(id,item);
      const channel=new BroadcastChannel('yezhai-clips-'+store.owner);
      channel.postMessage('saved');
      channel.close();
      return {id,size};
    }finally{
      if(store&&store!==guest)store.close();
      guest.close();
    }
  });
}

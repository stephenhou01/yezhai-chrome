// One revision per edit. A random suffix gives concurrent edits a stable ordering.
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function cleanNote(item){
  const {id,stamp,title,text,pinned}=item||{};
  if(!uuid.test(id)||typeof stamp!=='string'||!/^\d{13}-/.test(stamp)||!uuid.test(stamp.slice(14)))throw Error('便签版本无效。');
  if(item.deleted===true)return {id,stamp,deleted:true};
  if(typeof title!=='string'||typeof text!=='string'||title.length>180||text.length>48000||
    title.includes('\0')||text.includes('\0')||typeof pinned!=='boolean')throw Error('便签格式无效或超出长度限制。');
  return {id,stamp,time:Number(stamp.slice(0,13)),title,text,pinned};
}
export function revise(note){
  const time=Math.max(Date.now(),(note.time||0)+1);
  return cleanNote({...note,stamp:time+'-'+crypto.randomUUID()});
}
export function wins(next,old){
  return !old || (!!next.deleted!==!!old.deleted?!!next.deleted:next.stamp>old.stamp);
}

// One revision per edit. A random suffix gives concurrent edits a stable ordering.
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function cleanNote(item){
  const {id,stamp,title,text,pinned}=item||{};
  if(!uuid.test(id)||typeof stamp!=='string'||!/^\d{13}-/.test(stamp)||!uuid.test(stamp.slice(14)))throw Error('笔记版本无效。');
  if(item.deleted===true)return {id,stamp,deleted:true};
  if(typeof title!=='string'||typeof text!=='string'||title.length>180||text.length>48000||
    title.includes('\0')||text.includes('\0')||typeof pinned!=='boolean')throw Error('笔记格式无效或超出长度限制。');
  const data={id,stamp,time:Number(stamp.slice(0,13)),title,text,pinned};
  if(item.remindAt!==undefined){
    if(!Number.isSafeInteger(item.remindAt)||item.remindAt<=0||item.remindAt>253402300799999)throw Error('提醒时间无效。');
    data.remindAt=item.remindAt;
  }
  if(item.folder!==undefined){
    if(!validFolder(item.folder))throw Error('文件夹名称无效。');
    data.folder=item.folder;
  }
  if(item.position!==undefined){
    if(!Number.isSafeInteger(item.position))throw Error('笔记顺序无效。');
    data.position=item.position;
  }
  return data;
}
export function revise(note){
  const time=Math.max(Date.now(),(note.time||0)+1);
  return cleanNote({...note,stamp:time+'-'+crypto.randomUUID()});
}
export function wins(next,old){
  return !old || (!!next.deleted!==!!old.deleted?!!next.deleted:next.stamp>old.stamp);
}

export function validFolder(name){
  return typeof name==='string' && name.length>0 && name.length<=48 && name===name.trim() &&
    !/[\x00-\x1f]/.test(name) && !['全部便签','未分类'].includes(name);
}

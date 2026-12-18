// Immutable turns have independent IDs. Deleting a thread also blocks stale offline replies.
export async function openChatStore(owner) {
  const signed=owner!=='guest';
  const db=await new Promise((resolve,reject)=>{
    const r=indexedDB.open('yezhai-chats-v1-'+owner,1);
    r.onupgradeneeded=()=>{
      const turns=r.result.createObjectStore('turns',{keyPath:['thread','id']});
      turns.createIndex('thread','thread');
      turns.createIndex('pending','pending');
      r.result.createObjectStore('meta');
    };
    r.onerror=()=>reject(r.error);
    r.onsuccess=()=>resolve(r.result);
  });
  function run(mode,fn) {
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['turns','meta'],mode);
      const result=fn(tx.objectStore('turns'),tx.objectStore('meta'));
      tx.oncomplete=()=>resolve(result?.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  const get=key=>run('readonly',(_,m)=>m.get(key));
  const mode=async()=>await get('mode')||(signed?'cloud':'local');
  const setMode=value=>{
    if(!['local','off',...(signed?['cloud']:[])].includes(value))throw Error('保存选项无效');
    return run('readwrite',(_,m)=>m.put(value,'mode'));
  };
  function remove(s,thread,upload){
    const keys=s.index('thread').getAllKeys(thread);
    keys.onsuccess=()=>{
      for(const key of keys.result)s.delete(key);
      s.put({thread,id:thread,deleted:true,...(upload?{pending:1}:{})});
    };
  }
  function put(s,item,replace){
    const deleted=s.get([item.thread,item.thread]);
    deleted.onsuccess=()=>{
      if(deleted.result)return;
      if(replace)s.put(item);
      else{
        const existing=s.get([item.thread,item.id]);
        existing.onsuccess=()=>{if(!existing.result)s.put(item)};
      }
    };
  }
  async function save(item,initialMode,draft=false){
    const current=await mode();
    if(current==='off'||initialMode==='off')return;
    const cloud=new Blob([JSON.stringify(item)]).size<=480000 && initialMode==='cloud'&&current==='cloud';
    await run('readwrite',s=>put(s,{...item,cloud,...(draft?{draft:true}:{}),...(cloud&&!draft?{pending:1}:{})},true));
  }
  // Commit all turns and deletion markers together. A concurrent preference
  // change must never convert a local deletion into a cloud deletion.
  async function erase(threads,expectedMode){
    await run('readwrite',(s,m)=>{
      const r=m.get('mode');
      r.onsuccess=()=>{
        const current=r.result||(signed?'cloud':'local');
        if(current!==expectedMode){s.transaction.abort();return}
        for(const thread of threads)remove(s,thread,current==='cloud');
      };
    });
  }
  async function sync(api,onDeleted){
    if(!signed||await mode()!=='cloud')return;
    let more=true;
    while(more && await mode()==='cloud'){
      const after=await get('cursor')||'0';
      const batch=await run('readonly',s=>s.index('pending').getAll(1,12));
      const items=batch.map(({cloud,pending,...turn})=>turn);
      while(items.length>1&&new Blob([JSON.stringify(items)]).size>900000)items.pop();
      if(await mode()!=='cloud')return;
      const page=await api({items,after});
      if(!Array.isArray(page.items)||typeof page.after!=='string'||!/^\d+$/.test(page.after)||
        (page.more&&BigInt(page.after)<=BigInt(after)))throw Error('历史记录同步未确认');
      const deleted=new Set(page.items.filter(x=>x.deleted).map(x=>x.thread));
      await run('readwrite',(s,m)=>{
        for(const item of items){
          const r=s.get([item.thread,item.id]);
          r.onsuccess=()=>{
            if(r.result?.pending){const row=r.result;delete row.pending;s.put(row)}
          };
        }
        for(const thread of deleted)remove(s,thread,false);
        for(const item of page.items)if(!deleted.has(item.thread))put(s,{...item,cloud:true},false);
        m.put(page.after,'cursor');
        m.put(Date.now(),'last');
      });
      if(deleted.size)onDeleted?.([...deleted]);
      more=page.more||batch.length===12||items.length<batch.length;
    }
  }
  return {mode,setMode,save,erase,sync,
    last:()=>get('last'),
    pending:()=>run('readonly',s=>s.index('pending').count()),
    list:async()=>(await run('readonly',s=>s.getAll())).filter(x=>!x.deleted).sort((a,b)=>a.time-b.time),
    close:()=>db.close()};
}

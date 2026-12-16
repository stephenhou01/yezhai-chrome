import {$,element} from './ui.js';
import {clean} from './store.js';
import {cleanNote} from './note-data.js';
import {missingClips} from './snapshot.js';

const kinds=['clips','notes'];
const counts=data=>'收藏 '+data.clips+' 条 · 记事本 '+data.notes+' 条';
const size=data=>({clips:data.clips.length,notes:data.notes.length});
const empty=()=>({clips:[],notes:[]});

function split(data){
  const chunks=[];
  let chunk,bytes=0;
  for(const key of kinds)for(const item of data[key]){
    const length=new Blob([JSON.stringify(item)]).size+1;
    if(length>900000)throw Error('单条记录过大，无法备份。');
    if(!chunk||bytes+length>900000||chunk.clips.length+chunk.notes.length>=1000){
      chunk=empty();
      chunks.push(chunk);
      bytes=0;
    }
    chunk[key].push(item);
    bytes+=length;
  }
  if(!chunks.length)throw Error('本机暂无收藏或记事本可备份。');
  if(chunks.length>64)throw Error('备份超过 64 个分片，未上传。');
  return chunks;
}

async function read(api,version){
  const data=empty();
  if(version.id){
    for(let part=0;part<version.parts;part++){
      const result=await api('archive-read',{id:version.id,part});
      for(const key of kinds)data[key].push(...result[key]);
    }
  }else{
    for(const kind of kinds){
      const rows=data[kind];
      while(rows.length<version[kind]){
        const {items}=await api('archive-read',{day:version.day,kind,after:rows.at(-1)?.id});
        if(!items?.length)break;
        rows.push(...items);
      }
    }
  }
  for(const key of kinds){
    const rows=data[key].map(key==='notes'?cleanNote:clean);
    if(rows.length!==version[key]||rows.some(r=>r.deleted)||new Set(rows.map(r=>r.id)).size!==rows.length)
      throw Error('备份不完整，请重试或选择其他版本。');
    data[key]=rows;
  }
  return data;
}

// Match enough copies to preserve intentionally identical notes on repeated restores.
function missingNotes(saved,current){
  const key=n=>JSON.stringify([n.title,n.text,n.pinned,n.folder,n.remindAt]),known=new Map();
  for(const n of current)known.set(key(n),(known.get(key(n))||0)+1);
  return saved.filter(n=>{
    const count=known.get(key(n))||0;
    if(!count)return true;
    known.set(key(n),count-1);
    return false;
  });
}

export function setupNeonBackup({store,notes,api,changed}){
  const toggle=$('backupToggle'),cell=toggle.parentElement;
  const box=element('div'),save=element('button','立刻备份','secondary'),
    download=element('button','一键下载','secondary'),status=element('small');
  box.id='neonBackup';
  save.title='将本机当前账号的收藏和记事本一起备份到页摘云';
  download.title='下载最近一次页摘云备份（明文 JSON）';
  status.setAttribute('role','status');
  box.append(save,download,status);
  cell.append(box);

  const row=element('tr'),detail=element('td'),controls=element('fieldset'),
    versions=element('select'),actions=element('div'),confirm=element('div'),
    restore=element('button','恢复到本机','secondary'),exportVersion=element('button','下载此版本','secondary');
  row.id='backupHistory';
  row.hidden=true;
  detail.colSpan=3;
  toggle.setAttribute('aria-controls',row.id);
  toggle.setAttribute('aria-expanded','false');
  versions.setAttribute('aria-label','历史备份时间和内容');
  actions.append(restore,exportVersion);
  controls.append(element('legend','近 30 天的备份'),versions,actions,confirm);
  detail.append(controls);
  row.append(detail);
  cell.closest('tr').after(row);

  let history=[],timer;
  function reset(){
    clearTimeout(timer);
    confirm.replaceChildren();
    status.textContent='';
    status.dataset.state='';
  }
  versions.onchange=reset;
  async function run(message,task){
    if(controls.disabled)return;
    reset();
    controls.disabled=save.disabled=download.disabled=toggle.disabled=true;
    status.textContent=message;
    try{
      status.textContent=await task()||'';
      if(status.textContent)timer=setTimeout(()=>{status.textContent=''},10000);
    }catch(e){
      status.dataset.state='error';
      status.textContent=e instanceof TypeError?'连接页摘云失败，请重试。':e.message;
    }finally{controls.disabled=save.disabled=download.disabled=toggle.disabled=false}
  }
  async function snapshots(){
    const {manual,daily}=await api('archive-list');
    // Daily snapshots only have a UTC date. Prefer manual backups on the same day.
    const date=v=>v.day||new Date(v.time).toISOString().slice(0,10);
    return [...manual,...daily].sort((a,b)=>date(b).localeCompare(date(a)));
  }
  async function list(){
    history=await snapshots();
    versions.replaceChildren(...history.map(v=>{
      const label=v.id?'手动 · '+new Date(v.time).toLocaleString('zh-CN'):'自动 · '+v.day+' UTC';
      return element('option',label+' · '+counts(v));
    }));
    if(!history.length)versions.append(element('option','暂无备份'));
    versions.disabled=restore.disabled=exportVersion.disabled=!history.length;
  }
  toggle.onclick=()=>{
    if(!row.hidden){
      row.hidden=true;
      toggle.setAttribute('aria-expanded','false');
      reset();
      return;
    }
    run('正在读取备份…',async()=>{
      await list();
      row.hidden=false;
      toggle.setAttribute('aria-expanded','true');
    });
  };
  save.onclick=()=>run('正在备份…',async()=>{
    const data={clips:await store.clips(),notes:await notes.clips()};
    const id=crypto.randomUUID(),chunks=split(data);
    for(const [part,chunk] of chunks.entries()){
      status.textContent='正在备份 '+(part+1)+' / '+chunks.length;
      await api('archive-save',{id,part,parts:chunks.length,...chunk});
    }
    await list();
    const saved=history.find(v=>v.id===id);
    if(!saved||saved.clips!==data.clips.length||saved.notes!==data.notes.length)
      throw Error('未能确认完整备份，请查看历史。');
    versions.selectedIndex=history.indexOf(saved);
    return '已备份 · '+counts(saved);
  });
  async function downloadJSON(v){
    if(!v)throw Error('暂无云端备份，请先点「立刻备份」。');
    const data=await read(api,v);
    const file=new Blob([JSON.stringify({format:'yezhai-neon-v1',snapshot:v.time||v.day,...data},null,2)],{type:'application/json'});
    const link=element('a');
    link.href=URL.createObjectURL(file);
    link.download='yezhai-neon-'+(v.day||v.id)+'.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    return '已生成 JSON · '+(v.day||new Date(v.time).toLocaleString('zh-CN'))+' · '+counts(v);
  }
  download.onclick=()=>run('正在下载…',async()=>{
    const [latest]=await snapshots();
    return downloadJSON(latest);
  });
  exportVersion.onclick=()=>run('正在下载…',()=>downloadJSON(history[versions.selectedIndex]));
  restore.onclick=()=>run('正在比对本机内容…',async()=>{
    const data=await read(api,history[versions.selectedIndex]);
    async function missing(){
      return {clips:missingClips(data.clips,await store.clips()),notes:missingNotes(data.notes,await notes.clips())};
    }
    const preview=await missing();
    if(!preview.clips.length&&!preview.notes.length)return '本机已有全部内容，无需恢复。';
    const yes=element('button','确认恢复','secondary'),cancel=element('button','取消');
    confirm.append(element('p','将新增 '+counts(size(preview))+'。保留现有内容，旧版本另存为副本，并同步到已开启的位置。'),yes,cancel);
    cancel.onclick=reset;
    yes.onclick=()=>run('正在恢复…',async()=>{
      const add=await missing();
      if(add.clips.length)await store.restore(add.clips);
      if(add.notes.length)await notes.restore(add.notes);
      await changed();
      return '已恢复 · '+counts(size(add));
    });
  });
}

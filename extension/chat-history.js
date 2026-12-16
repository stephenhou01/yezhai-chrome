import {$,element,action,handle,toast} from './ui.js';
import {openChatStore} from './chat-store.js';
import {request} from './cloud.js';
import {shareURL} from './source.js';

export function historyReference(ref){
  if(!ref)return;
  if(ref.type==='quote')return {type:'quote',text:ref.text};
  if(ref.type==='page')return {type:'page',url:shareURL(ref.url)};
  return {type:'shot'};
}

export async function setupHistory(owner,session,resume,reset,syncAll){
  const db=await openChatStore(owner),dialog=$('chatHistory');
  const channel=new BroadcastChannel('yezhai-history-'+owner);
  const date=time=>new Date(time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  let threads=new Map(),syncing=false,failed=false;
  function render(){
    const query=$('historyQuery').value.trim().toLowerCase();
    const root=$('historyRows');
    root.replaceChildren();
    const groups=[...threads.values()].sort((a,b)=>b.at(-1).time-a.at(-1).time);
    for(const rows of groups){
      const first=rows[0],last=rows.at(-1);
      const text=x=>[x.reference?.text,x.reference?.url,x.question,x.answer].filter(Boolean).join(' ');
      if(query&&!rows.some(x=>text(x).toLowerCase().includes(query)))continue;
      const row=element('div',null,'historyRow');
      const open=action('',null,()=>{
        if($('chat').hidden)document.querySelector('header [data-view=chat]').click();
        if(resume(rows))dialog.close();
      });
      open.className='openChat';
      open.append(element('strong',first.reference?.text||first.question),
        element('span',last.answer||last.question),
        element('small',date(last.time)+' · '+rows.length+' 轮 · '+(rows.some(x=>x.pending)?'待同步':last.draft?'未完成':last.cloud?'页摘云':'仅本机')));
      const del=action('删除',null,async()=>{
        if(del.textContent==='删除'){
          del.textContent='确认删除';
          del.title='删除本次对话的所有轮次';
          setTimeout(()=>{del.textContent='删除'},4500);
          return;
        }
        try{
          await db.erase(first.thread);
          reset(first.thread);
          changed(first.thread);
          await refresh();
        }catch(e){handle(e)}
      });
      del.className='danger';
      row.append(open,del);
      root.append(row);
    }
    if(!root.childElementCount)root.append(element('p',query?'没有找到相关对话':'还没有保存的对话'));
  }
  async function refresh(){
    const mode=await db.mode();
    $('historyBadge').textContent=mode==='cloud'?(failed?'同步异常':'云同步'):mode==='local'?'本机':'不保存';
    $('retainChats').checked=mode!=='off';
    $('syncChats').disabled=!session||mode==='off';
    $('syncChats').checked=mode==='cloud';
    $('syncChatsNow').hidden=mode!=='cloud';
    $('syncChatsNow').disabled=syncing;
    $('chatPolicy').textContent=mode==='cloud'?'本机和页摘云（Neon）':mode==='off'?'不保存新对话':'仅保存在本机';
    const last=await db.last(),pending=await db.pending();
    $('historyState').textContent=mode==='cloud'?(syncing?'正在同步…':failed?'同步未完成，请检查网络、账号或空间。':pending?pending+' 项待同步':last?'上次同步 · '+date(last):'等待首次同步'):
      mode==='off'?'新对话不保存，已有记录保留。':session?'新记录仅存本机，不会自动补传。':'游客记录仅保留在这台电脑。';
    if(!dialog.open)return;
    threads=new Map();
    for(const item of await db.list()){
      if(!threads.has(item.thread))threads.set(item.thread,[]);
      threads.get(item.thread).push(item);
    }
    render();
  }
  function changed(deleted){channel.postMessage({deleted})}
  channel.onmessage=({data})=>{
    if(data.deleted)reset(data.deleted);
    refresh().catch(handle);
  };
  async function set(){
    const value=!$('retainChats').checked?'off':session&&$('syncChats').checked?'cloud':'local';
    await db.setMode(value);
    failed=false;
    changed();
    await refresh();
  }
  $('retainChats').onchange=$('syncChats').onchange=()=>set().catch(handle);
  $('historyQuery').oninput=render;
  $('closeHistory').onclick=()=>dialog.close();
  $('syncChatsNow').onclick=syncAll;
  $('historyButton').onclick=$('chatSettings').onclick=()=>{
    $('historyQuery').value='';
    dialog.showModal();
    refresh().catch(handle);
  };
  await refresh();
  return {
    mode:db.mode,
    async save(turn,mode,draft){
      try{await db.save(turn,mode,draft);changed();if(dialog.open)await refresh()}
      catch{toast('这次对话未能写入本机，请检查存储空间。')}
    },
    async sync(){
      if(!session||await db.mode()!=='cloud')return;
      syncing=true;failed=false;
      try{
        await refresh();
        await db.sync(body=>request(session.token,'chat-sync',body));
        changed();
      }catch{failed=true}
      finally{syncing=false;await refresh()}
    }
  };
}

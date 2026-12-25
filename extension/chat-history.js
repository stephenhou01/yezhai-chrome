import {searchPattern,preview} from './clip-text.js';
import {$,highlight,element,action,handle,toast} from './ui.js';
import {openChatStore} from './chat-store.js';
import {request,sessionExpired,expiredMessage} from './cloud.js';
import {shareURL} from './source.js';

export function historyReference(ref){
  if(!ref)return;
  if(ref.type==='quote')return {type:'quote',text:ref.text};
  if(ref.type==='page')return {type:'page',url:shareURL(ref.url)};
  return {type:'shot'};
}

export async function setupHistory(owner,session,resume,reset,syncAll){
  const db=await openChatStore(owner),pane=$('chatHistory'),root=$('historyRows');
  const channel=new BroadcastChannel('yezhai-history-'+owner);
  const date=time=>new Date(time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit'});
  const selected=new Set();
  let threads=[],visible=[],syncing=false,failed=false,multi=false,confirmation=null;
  let policy,midnight,revision=0,deleting=false;

  function options(open){
    $('historyPrefs').hidden=!open;
    $('historyOptions').setAttribute('aria-expanded',String(open));
  }
  function controls(){
    $('historySelect').textContent=multi?'取消多选':'多选';
    $('historySelect').setAttribute('aria-pressed',String(multi));
    $('historySelect').disabled=!!confirmation||(!visible.length&&!multi);
    $('historyBatch').hidden=!multi||!!confirmation;
    $('historySelected').textContent='已选 '+selected.size+' 项';
    $('historyDelete').disabled=!selected.size;
    const all=$('historyAll');
    all.disabled=!visible.length;
    all.checked=visible.length>0&&selected.size===visible.length;
    all.indeterminate=selected.size>0&&!all.checked;
    $('historyConfirm').hidden=!confirmation;
    root.inert=!!confirmation;
    $('historyQuery').disabled=!!confirmation;
    $('historyOptions').disabled=!!confirmation;
    $('historyAccept').disabled=$('historyCancel').disabled=deleting;
  }
  function confirmDelete(ids){
    if(!ids.length||deleting)return;
    options(false);
    confirmation={ids,policy};
    $('historyWarning').textContent='删除这 '+ids.length+' 段对话的全部问答？'+
      (policy==='cloud'?'删除会同步到其他设备。':'仅删除本机记录。')+'无法撤销。';
    controls();
    $('historyCancel').focus();
  }
  function toggle(id,checked){
    if(checked)selected.add(id);else selected.delete(id);
    controls();
  }
  function makeRow(rows,pattern,snippet,day){
    const first=rows[0],last=rows.at(-1),id=first.thread;
    const title=first.reference?.text||first.question;
    const row=element('div',null,'historyRow');
    const open=action('',null,()=>{
      if(multi){
        box.checked=!box.checked;
        toggle(id,box.checked);
        return;
      }
      document.querySelector('header [data-view=chat]').click();
      resume(rows,pattern);
    });
    open.className='openChat';
    const state=rows.some(x=>x.pending)?'待同步':last.draft?'未完成':last.cloud?'页摘云':'仅本机';
    const when=day==='更早'?date(last.time):clock.format(last.time);
    open.append(highlight(element('strong'),title.slice(0,180),pattern),
      highlight(element('span'),snippet,pattern),
      element('small',when+' · '+rows.length+' 轮 · '+state));
    let box;
    if(multi){
      box=element('input');
      box.type='checkbox';
      box.checked=selected.has(id);
      box.setAttribute('aria-label','选择 '+title.slice(0,60));
      box.onchange=()=>toggle(id,box.checked);
      row.append(box,open);
    }else{
      const del=action('','trash',()=>confirmDelete([id]));
      del.className='icon deleteChat';
      del.title='删除对话';
      del.setAttribute('aria-label','删除 '+title.slice(0,60));
      row.append(open,del);
    }
    return row;
  }
  function render(){
    if(pane.hidden)return;
    const pattern=searchPattern($('historyQuery').value);
    const now=new Date();
    const today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
    const yesterday=new Date(today),tomorrow=new Date(today);
    yesterday.setDate(today.getDate()-1);
    tomorrow.setDate(today.getDate()+1);
    clearTimeout(midnight);
    midnight=setTimeout(render,tomorrow-now+100);
    const sections=new Map();
    visible=[];
    for(const rows of threads){
      const last=rows.at(-1);
      let snippet=(last.answer||last.question).slice(0,200);
      if(pattern){
        let hit;
        for(const turn of rows){
          hit=preview({question:turn.question,answer:turn.answer,quote:turn.reference?.text,url:turn.reference?.url},'',pattern);
          if(hit)break;
        }
        if(!hit)continue;
        snippet=hit.label+' · '+hit.text;
      }
      const day=last.time>=today?'今天':last.time>=yesterday?'昨天':'更早';
      if(!sections.has(day))sections.set(day,[]);
      sections.get(day).push(makeRow(rows,pattern,snippet,day));
      visible.push(last.thread);
    }
    const shown=new Set(visible);
    for(const id of selected)if(!shown.has(id))selected.delete(id);
    if(confirmation&&!deleting&&confirmation.ids.some(id=>!shown.has(id)))confirmation=null;
    const fragment=document.createDocumentFragment();
    for(const [name,rows] of sections){
      const group=element('section'),heading=element('h2',name);
      heading.append(element('small',String(rows.length)));
      group.append(heading,...rows);
      fragment.append(group);
    }
    if(!visible.length)fragment.append(element('p',pattern?'没有找到相关对话':'还没有保存的对话'));
    root.replaceChildren(fragment);
    controls();
  }
  function changeSelection(enabled){
    selected.clear();
    multi=enabled;
    confirmation=null;
    if(enabled)options(false);
    render();
  }
  $('historySelect').onclick=()=>changeSelection(!multi);
  $('historyAll').onchange=()=>{
    selected.clear();
    if($('historyAll').checked)for(const id of visible)selected.add(id);
    for(const box of root.querySelectorAll('input'))box.checked=$('historyAll').checked;
    controls();
  };
  $('historyDelete').onclick=()=>confirmDelete([...selected]);
  $('historyCancel').onclick=()=>{confirmation=null;controls()};
  $('historyAccept').onclick=async()=>{
    if(!confirmation||deleting)return;
    const {ids,policy:expected}=confirmation;
    deleting=true;
    controls();
    try{
      await db.erase(ids,expected);
      ids.forEach(reset);
      changed(ids);
      confirmation=null;multi=false;selected.clear();
      toast('已删除 '+ids.length+' 段对话');
    }catch{toast('删除未完成，请核对保存设置后重试。')}
    finally{
      confirmation=null;
      deleting=false;
      await refresh().catch(handle);
      controls();
    }
  };
  $('historyOptions').onclick=()=>options($('historyPrefs').hidden);
  pane.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||deleting)return;
    if(confirmation)$('historyCancel').click();
    else if(multi)changeSelection(false);
    else return;
    event.preventDefault();
  });
  $('historyQuery').oninput=()=>{
    selected.clear();root.scrollTop=0;
    render();
  };
  async function refresh(){
    const ticket=++revision;
    const [mode,last,pending]=await Promise.all([db.mode(),db.last(),db.pending()]);
    if(ticket!==revision)return;
    if(policy!==mode&&!deleting)confirmation=null;
    policy=mode;
    $('historyBadge').textContent=mode==='cloud'?(failed?'同步异常':'云同步'):mode==='local'?'本机':'不保存';
    $('retainChats').checked=mode!=='off';
    $('syncChats').disabled=!session||mode==='off';
    $('syncChats').checked=mode==='cloud';
    $('syncChatsNow').hidden=mode!=='cloud';
    $('syncChatsNow').disabled=sessionExpired||syncing;
    $('chatPolicy').textContent=mode==='cloud'?'本机和页摘云（Neon）':mode==='off'?'不保存新对话':'仅保存在本机';
    $('historyState').textContent=mode==='cloud'?(sessionExpired?expiredMessage:syncing?'正在同步…':failed?'同步未完成，请检查网络、账号或空间。':pending?pending+' 项待同步':last?'上次同步 · '+date(last):'等待首次同步'):
      mode==='off'?'新对话不保存，已有记录保留。':session?'新记录仅存本机，不会自动补传。':'游客记录仅保留在这台电脑。';
    if(pane.hidden)return;
    const groups=new Map();
    for(const item of await db.list()){
      if(!groups.has(item.thread))groups.set(item.thread,[]);
      groups.get(item.thread).push(item);
    }
    if(ticket!==revision||pane.hidden)return;
    threads=[...groups.values()].sort((a,b)=>b.at(-1).time-a.at(-1).time);
    render();
  }
  function changed(deleted=[]){channel.postMessage({deleted})}
  channel.onmessage=({data})=>{
    // Another open panel may still run the previous version.
    if(data.deleted)[].concat(data.deleted).forEach(reset);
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
  document.addEventListener('login-expired',()=>refresh().catch(handle));
  $('syncChatsNow').onclick=syncAll;
  await refresh();
  return {
    viewChanged(view,section){
      clearTimeout(midnight);
      selected.clear();
      multi=false;confirmation=null;
      threads=[];visible=[];
      root.replaceChildren();
      if(view!=='chatHistory')return;
      $('historyQuery').value='';
      options(section==='settings');
      controls();
      refresh().catch(handle);
    },
    mode:db.mode,
    async save(turn,mode,draft){
      try{await db.save(turn,mode,draft);changed();if(!pane.hidden)await refresh()}
      catch{toast('这次对话未能写入本机，请检查存储空间。')}
    },
    async sync(){
      if(!session||await db.mode()!=='cloud')return;
      syncing=true;failed=false;
      try{
        await refresh();
        const removed=[];
        await db.sync(body=>request(session.token,'chat-sync',body),ids=>{
          ids.forEach(reset);
          removed.push(...ids);
        });
        changed(removed);
      }catch{failed=true}
      finally{syncing=false;await refresh()}
    }
  };
}

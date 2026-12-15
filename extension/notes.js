import {$,element,handle,toast} from './ui.js';
import {notes,triggerNotes,cloudNotes} from './destinations.js';
import {revise} from './note-data.js';

const date=time=>new Date(time).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'});
const when=time=>date(time)+' '+new Date(time).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
let current,entries=[],timer,search='',generation=0;
let channel,paint;
function matches(n){
  return !search || n.title.toLocaleLowerCase().includes(search)||n.text.toLocaleLowerCase().includes(search);
}
function render(){
  clearTimeout(paint);
  const list=$('noteList'),out=document.createDocumentFragment();
  const rows=entries.filter(matches).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.time-a.time);
  $('noteCount').textContent=rows.length+' 条便签';
  if(!rows.length)out.append(element('p',search?'无匹配便签':'暂无便签'));
  for(const n of rows){
    const button=element('button'),title=n.title.trim()||n.text.trim().split('\n')[0]||'新建便签';
    button.setAttribute('aria-current',String(n.id===current?.id));
    const body=n.text.trim(),pos=search?body.toLocaleLowerCase().indexOf(search):-1;
    const start=Math.max(0,pos-6);
    button.append(element('strong',(n.pinned?'◆ ':'')+title.slice(0,90)),
      element('span',(start?'…':'')+body.slice(start,start+90)||'无正文'),element('small',date(n.time)));
    button.onclick=()=>select(entries.find(item=>item.id===n.id));
    out.append(button);
  }
  list.replaceChildren(out);
}
function meta(){
  $('pinNote').setAttribute('aria-pressed',String(current.pinned));
  $('pinNote').title=current.pinned?'取消置顶':'置顶便签';
  $('noteFoot').textContent=when(current.time)+' · '+current.text.length+' 字';
}
function select(n){
  current=n;
  $('editor').hidden=!n;
  $('noteEmpty').hidden=!!n;
  if(n){
    $('noteTitle').value=n.title;
    $('noteText').value=n.text;
    $('noteStatus').textContent='已存本机';
    meta();
    notes.put('selected',n.id).catch(handle);
  }
  render();
}
function save(next){
  ++generation;
  const entry=revise(next);
  entries=entries.filter(n=>n.id!==entry.id);
  if(entry.deleted)select(entries.find(matches));
  else{
    entries.unshift(entry);
    current=entry;
    meta();
    clearTimeout(paint);
    paint=setTimeout(render,120);
    $('noteStatus').textContent='保存中…';
  }
  // Start the local transaction on every keystroke. Only network writes are debounced.
  notes.merge([entry]).then(()=>{
    if(current===entry)$('noteStatus').textContent='已存本机';
    channel.postMessage(entry.id);
    clearTimeout(timer);
    timer=setTimeout(triggerNotes,1300);
  }).catch(e=>{
    $('noteStatus').textContent='保存失败';
    handle(e);
  });
}
export async function refreshNotes(){
  const seq=++generation;
  const id=current?.id||await notes.get('selected');
  const rows=await notes.clips();
  if(seq!==generation)return;
  entries=rows;
  const next=rows.find(n=>n.id===id&&matches(n))||rows.find(matches);
  if(current && next?.stamp===current.stamp)render();
  else select(next);
}
export async function setupNotes(){
  channel=new BroadcastChannel('yezhai-notes-'+notes.owner);
  channel.onmessage=()=>refreshNotes().catch(handle);
  document.addEventListener('notes-changed',()=>refreshNotes().catch(handle));
  $('noteSearch').oninput=()=>{
    search=$('noteSearch').value.trim().toLocaleLowerCase();
    if(current && matches(current))render();
    else select(entries.find(matches));
  };
  $('toggleList').onclick=()=>{
    const hidden=$('notes').classList.toggle('collapsed');
    $('toggleList').setAttribute('aria-expanded',String(!hidden));
  };
  $('newNote').onclick=$('firstNote').onclick=()=>{
    search=$('noteSearch').value='';
    const entry=revise({id:crypto.randomUUID(),title:'',text:'',pinned:false});
    select(entry);save(entry);render();
    $('noteTitle').focus();
    $('noteList').scrollTop=0;
  };
  for(const id of ['noteTitle','noteText'])$(id).oninput=()=>{
    if(!current)return;
    if(search)search=$('noteSearch').value='';
    save({...current,title:$('noteTitle').value,text:$('noteText').value});
  };
  $('noteTitle').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('noteText').focus()}};
  $('pinNote').onclick=()=>{if(current)save({...current,pinned:!current.pinned})};
  $('deleteNote').onclick=()=>{
    if(!current || !confirm('删除这条便签？已开启同步的位置也会收到删除记录。'))return;
    save({...current,deleted:true});
    toast('已删除便签');
  };
  await refreshNotes();
  cloudNotes();
}

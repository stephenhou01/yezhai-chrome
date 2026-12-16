import {$,element,decorate,handle,toast} from './ui.js';
import {notes} from './destinations.js';
import {revise,validFolder} from './note-data.js';
import {compareNotes,position,reorder,setupDivider} from './note-layout.js';

const date=time=>new Date(time).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'});
const when=time=>date(time)+' '+new Date(time).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
let current,entries=[],search='',generation=0,channel,paint;
let folders=[],folder=null,gallery=false,reading=false,drag;
const label=name=>name===null?'全部笔记':name||'未分类';
const remember=(key,value)=>notes.put(key,value).catch(handle);
const browsing=()=>gallery&&!reading;
function matches(n){
  return (folder===null||(n.folder||'')===folder) &&
    (!search||n.title.toLocaleLowerCase().includes(search)||n.text.toLocaleLowerCase().includes(search));
}
const visible=()=>entries.filter(matches).sort(compareNotes);
function renderFolders(){
  const counts=new Map([[null,entries.length]]);
  for(const n of entries){
    const name=n.folder||'';
    counts.set(name,(counts.get(name)||0)+1);
    if(name&&!folders.includes(name))folders.push(name);
  }
  const out=document.createDocumentFragment();
  for(const name of [null,'',...folders]){
    const button=element('button');
    button.append(element('span',label(name)),element('small',String(counts.get(name)||0)));
    decorate(button,name===null?'list':'folder',label(name));
    button.setAttribute('aria-current',String(folder===name));
    button.onclick=()=>chooseFolder(name);
    if(name!==null){
      button.dataset.folder=name;
      if(name)draggable(button,{folder:name});
    }
    out.append(button);
  }
  $('folderList').replaceChildren(out);
  $('editFolder').hidden=!folder;
}
function render(){
  clearTimeout(paint);
  if(drag)return;
  renderFolders();
  const list=$('noteList'),out=document.createDocumentFragment(),rows=visible();
  const grid=browsing(),host=grid?$('noteWorkspace'):$('noteNav');
  if(list.parentElement!==host)host.append(list);
  list.hidden=gallery&&reading;
  $('notes').classList.toggle('gallery',gallery);
  $('galleryView').setAttribute('aria-pressed',String(gallery));
  $('listView').setAttribute('aria-pressed',String(!gallery));
  $('backGallery').hidden=!gallery||!reading;
  $('editor').hidden=grid||!current;
  $('remindNote').hidden=$('pinNote').hidden=$('deleteNote').hidden=grid||!current;
  $('noteEmpty').hidden=grid||!!current;
  $('folderName').textContent=label(!grid&&current?current.folder||'':folder);
  $('folderName').title=$('folderName').textContent;
  $('noteCount').textContent=rows.length+' 条笔记';
  if(!rows.length)out.append(element('p',search?'无匹配笔记':grid?'暂无笔记，点击左上角新建':'暂无笔记'));
  for(const n of rows){
    const button=element('button'),title=n.title.trim()||n.text.trim().split('\n')[0]||'新建笔记';
    button.setAttribute('aria-current',String(!grid&&n.id===current?.id));
    button.dataset.note=n.id;
    button.title=title.slice(0,90)+' · 拖到文件夹或笔记之间，按 Option / Alt + ↑ ↓ 排序';
    const body=n.text.trim(),pos=search?body.toLocaleLowerCase().indexOf(search):-1;
    const start=Math.max(0,pos-6);
    button.append(element('strong',(n.pinned?'◆ ':'')+title.slice(0,90)),
      element('span',(start?'…':'')+body.slice(start,start+(grid?260:90))||'无正文'),
      element('small',n.remindAt?(n.remindAt<=Date.now()?'已到期 · ':'提醒 · ')+when(n.remindAt):date(n.time)+(folder===null&&n.folder?' · '+n.folder:'')));
    button.onclick=()=>{reading=gallery;select(n)};
    draggable(button,{id:n.id});
    button.onkeydown=e=>{
      if(!e.altKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
      e.preventDefault();
      const down=e.key==='ArrowDown',target=rows[rows.indexOf(n)+(down?1:-1)];
      if(target){
        sortNote(n,target,down);
        list.querySelector('[data-note="'+n.id+'"]')?.focus();
      }
    };
    out.append(button);
  }
  list.replaceChildren(out);
}
function meta(){
  const due=current.remindAt<=Date.now();
  $('remindNote').setAttribute('aria-pressed',String(!!current.remindAt));
  $('noteReminder').hidden=!current.remindAt;
  if(current.remindAt){
    $('noteReminder').classList.toggle('due',due);
    if($('noteReminder').lastChild.nodeType===Node.TEXT_NODE)$('noteReminder').lastChild.remove();
    $('noteReminder').append((due?'已到期 · ':'提醒 · ')+when(current.remindAt));
  }
  $('pinNote').setAttribute('aria-pressed',String(current.pinned));
  $('pinNote').title=current.pinned?'取消置顶':'置顶笔记';
  $('noteFoot').textContent=when(current.time)+' · '+current.text.length+' 字';
}
function select(n){
  current=n;
  if(n){
    $('noteTitle').value=n.title;
    $('noteText').value=n.text;
    $('noteStatus').textContent='已存本机';
    meta();
    remember('selected',n.id);
  }else reading=false;
  render();
}
function chooseFolder(name){
  folder=name;
  search=$('noteSearch').value='';
  reading=false;
  remember('activeFolder',folder);
  select(current&&matches(current)?current:visible()[0]);
  $('noteList').scrollTop=0;
}
function persist(changes){
  ++generation;
  return notes.merge(changes).then(()=>{
    channel.postMessage('changed');
    document.dispatchEvent(new Event('notebook-updated'));
  });
}
function save(next){
  const entry=revise({...next,position:position(next)});
  entries=entries.filter(n=>n.id!==entry.id);
  if(entry.deleted)select(visible()[0]);
  else{
    entries.unshift(entry);
    current=entry;
    meta();
    clearTimeout(paint);
    paint=setTimeout(render,120);
    $('noteStatus').textContent='保存中…';
  }
  return persist([entry]).then(()=>{
    if(current===entry)$('noteStatus').textContent='已存本机';
  }).catch(e=>{$('noteStatus').textContent='保存失败';handle(e);refreshNotes().catch(handle)});
}
function organize(items){
  if(!items.length)return;
  const changes=items.map(n=>revise({...n,position:position(n)}));
  const map=new Map(changes.map(n=>[n.id,n]));
  entries=entries.map(n=>map.get(n.id)||n);
  if(current&&map.has(current.id)){
    current=map.get(current.id);
    meta();
  }
  if(!current||!matches(current))select(visible()[0]);
  else render();
  persist(changes).catch(e=>{handle(e);refreshNotes().catch(handle)});
}
function sortNote(n,target,after){
  if(n.pinned!==target.pinned)return toast('置顶笔记和普通笔记分别排序');
  organize(reorder(entries,n,target,after));
}
function draggable(button,data){
  button.draggable=true;
  button.ondragstart=e=>{
    drag=data;
    e.dataTransfer.effectAllowed='move';
    e.dataTransfer.setData('application/x-yezhai-note','move');
    button.classList.add('dragging');
  };
  button.ondragend=()=>{drag=null;clearDrop();render()};
}
function clearDrop(){
  $('notes').querySelectorAll('[data-drop]').forEach(el=>delete el.dataset.drop);
}
function setupDrag(){
  const area=$('noteSplit');
  function target(e){
    const dest=e.target.closest('[data-folder],[data-note]');
    if(!drag||!dest)return;
    if(drag.folder!==undefined&&(!dest.dataset.folder||dest.dataset.folder===drag.folder))return;
    if(drag.id&&drag.id===dest.dataset.note)return;
    return dest;
  }
  function after(e,el){
    const box=el.getBoundingClientRect();
    return browsing()&&el.dataset.note?e.clientX>box.left+box.width/2:e.clientY>box.top+box.height/2;
  }
  area.ondragover=e=>{
    const dest=target(e);
    clearDrop();
    if(!dest)return;
    e.preventDefault();
    e.dataTransfer.dropEffect='move';
    dest.dataset.drop=drag.id&&dest.hasAttribute('data-folder')?'into':after(e,dest)?'after':'before';
  };
  area.ondragleave=e=>{if(!area.contains(e.relatedTarget))clearDrop()};
  area.ondrop=e=>{
    const dest=target(e);
    if(!dest)return;
    e.preventDefault();
    const {id,folder:name}=drag,below=after(e,dest);
    clearDrop();drag=null;
    if(name){
      folders=folders.filter(f=>f!==name);
      folders.splice(folders.indexOf(dest.dataset.folder)+Number(below),0,name);
      remember('folders',folders);
      render();
      return;
    }
    const n=entries.find(n=>n.id===id);
    if(!n)return render();
    if(dest.hasAttribute('data-folder')){
      const to=dest.dataset.folder;
      if((n.folder||'')===to)return render();
      organize([{...n,folder:to||undefined}]);
      toast('已移至「'+label(to)+'」');
    }else{
      const next=entries.find(item=>item.id===dest.dataset.note);
      if(next)sortNote(n,next,below);
      render();
    }
  };
}
function setupFolders(){
  const form=$('folderForm'),input=$('folderInput'),dialog=$('folderDialog');
  let original;
  function open(name){
    original=name;
    $('folderHeading').textContent=name?'管理文件夹':'新建文件夹';
    $('folderHint').textContent=name?'移除文件夹后，里面的笔记会保留在「未分类」。':'';
    $('removeFolder').hidden=!name;
    input.value=name||'';
    input.setCustomValidity('');
    dialog.showModal();
    input.select();
  }
  $('addFolder').onclick=()=>open(null);
  $('editFolder').onclick=()=>open(folder);
  $('cancelFolder').onclick=()=>dialog.close();
  input.oninput=()=>input.setCustomValidity('');
  function apply(name){
    if(original){
      folders=folders.map(f=>f===original?name:f).filter(Boolean);
      organize(entries.filter(n=>n.folder===original).map(n=>({...n,folder:name||undefined})));
    }else folders.push(name);
    remember('folders',folders);
    chooseFolder(name);
    dialog.close();
  }
  $('removeFolder').onclick=()=>apply('');
  form.onsubmit=e=>{
    e.preventDefault();
    const name=input.value.trim();
    if(name===original)return dialog.close();
    if(!validFolder(name)||name===label(null)||folders.includes(name)){
      input.setCustomValidity('请输入有效且不重复的文件夹名称。');
      input.reportValidity();
      return;
    }
    apply(name);
  };
}

export async function refreshNotes(){
  const seq=++generation;
  const id=current?.id||await notes.get('selected');
  const rows=await notes.clips();
  if(seq!==generation)return;
  entries=rows;
  document.dispatchEvent(new Event('notebook-updated'));
  const next=rows.find(n=>n.id===id&&matches(n))||visible()[0];
  if(current&&next?.stamp===current.stamp&&next.id===current.id)render();
  else select(next);
}
export async function setupNotes(){
  const [width,mode,names,active]=await Promise.all(['navWidth','gallery','folders','activeFolder'].map(notes.get));
  gallery=!!mode;
  folders=names||[];
  folder=active??null;
  if(folder&&!folders.includes(folder))folders.push(folder);
  setupDivider(notes,width);
  setupFolders();
  setupReminders();
  setupDrag();
  channel=new BroadcastChannel('yezhai-notes-'+notes.owner);
  channel.onmessage=()=>refreshNotes().catch(handle);
  document.addEventListener('notes-changed',()=>refreshNotes().catch(handle));
  $('noteSearch').oninput=()=>{
    search=$('noteSearch').value.trim().toLocaleLowerCase();
    reading=false;
    if(current&&matches(current))render();
    else select(visible()[0]);
  };
  $('toggleList').onclick=()=>{
    const hidden=$('notes').classList.toggle('collapsed');
    $('toggleList').setAttribute('aria-expanded',String(!hidden));
  };
  function view(grid){
    gallery=grid;
    reading=false;
    remember('gallery',grid);
    render();
    if(!grid)$('noteList').querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
  }
  $('galleryView').onclick=$('backGallery').onclick=()=>view(true);
  $('listView').onclick=()=>view(false);
  $('newNote').onclick=$('firstNote').onclick=()=>{
    search=$('noteSearch').value='';
    reading=gallery;
    const first=entries.reduce((min,n)=>Math.min(min,position(n)),-Date.now());
    const entry=revise({id:crypto.randomUUID(),title:'',text:'',pinned:false,folder:folder||undefined,
      position:Number.isSafeInteger(first-1024)?first-1024:-Date.now()});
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
    if(!current||!confirm('删除这条笔记？已开启同步的位置也会收到删除记录。'))return;
    reading=false;
    save({...current,deleted:true});
    toast('已删除笔记');
  };
  await refreshNotes();
}

export const notebook=()=>entries;
export function openTask(id){
  const target=entries.find(n=>n.id===id);
  if(!target)return toast('笔记已移除');
  folder=null;
  remember('activeFolder',null);
  search=$('noteSearch').value='';
  reading=gallery;
  select(target);
  $('noteText').focus();
}
export function finishTask(id,at){
  const target=entries.find(n=>n.id===id);
  if(target?.remindAt!==at)return;
  organize([{...target,remindAt:undefined}]);
}
export function updateDueTimes(){
  if(current)meta();
  render();
}
function setupReminders(){
  const dialog=$('reminderDialog'),input=$('remindAt');
  let editing;
  const fill=date=>{
    date.setSeconds(0,0);
    input.value=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
    input.setCustomValidity('');
  };
  input.oninput=()=>input.setCustomValidity('');
  $('inHour').onclick=()=>fill(new Date(Date.now()+3600000));
  $('tomorrow').onclick=()=>{
    const d=new Date();
    d.setDate(d.getDate()+1);
    d.setHours(9,0);
    fill(d);
  };
  $('remindNote').onclick=$('noteReminder').onclick=()=>{
    if(!current)return;
    editing=current;
    $('clearReminder').hidden=!current.remindAt;
    fill(new Date(current.remindAt||Date.now()+3600000));
    dialog.showModal();
  };
  function apply(remindAt){
    dialog.close();
    if(!current||current.stamp!==editing.stamp||current.id!==editing.id)return toast('笔记已更改，请重新设置');
    save({...current,remindAt});
  }
  $('clearReminder').onclick=()=>apply(undefined);
  $('reminderForm').onsubmit=e=>{
    e.preventDefault();
    const time=new Date(input.value).getTime();
    if(!Number.isSafeInteger(time)||time<=Date.now()||time>253402300799999){
      input.setCustomValidity('请选择之后的有效时间');
      return input.reportValidity();
    }
    apply(time);
  };
}

import {$,element,handle,toast} from './ui.js';
import {request} from './cloud.js';
import {notes} from './destinations.js';
import {notebook,openTask,finishTask,updateDueTimes} from './notes.js';

const names=['鼠','牛','虎','兔','龙','蛇','马','羊','猴','鸡','狗','猪'];
// Match the previous cat, dog, owl, rabbit, fox and panda to the new set.
const legacy=[2,10,9,3,4,11];
const dateTime=time=>new Date(time).toLocaleString('zh-CN',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const day=time=>{
  const d=new Date(time);
  return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000;
};
function face(el,id){
  el.style.backgroundPosition=(id%4)*100/3+'% '+Math.floor(id/4)*50+'%';
  el.dataset.zodiac=names[id];
}
export async function setupProfile(store,session,show,account){
  const avatar=$('accountButton'),form=$('profileForm');
  const defaultName=session?.email.split('@')[0]||'游客模式';
  let data=await store.get('profile')||{},chosen,timer,saved=0;
  const selected=()=>data.zodiac??legacy[data.avatar]??(session?2:3);
  let first=await store.get('firstUse');
  if(!first){
    const rows=[...await store.clips(),...notebook()];
    first=rows.reduce((t,n)=>n.time>0?Math.min(t,n.time):t,Date.now());
    await store.put('firstUse',first);
  }
  const inbox=()=>notebook().filter(n=>n.remindAt).sort((a,b)=>a.remindAt-b.remindAt);
  function identity(){
    const label=data.nickname||defaultName;
    $('accountName').textContent=$('displayName').textContent=label;
    $('profileEmail').textContent=session?.email||'仅在此浏览器保存个人资料';
    $('displayAccount').textContent=session?.email||'游客 · 个人资料保存在本机';
    face(avatar,selected());
    face($('smallPortrait'),selected());
    face($('portrait'),form.hidden?selected():chosen);
    refresh();
  }
  async function stats(){
    const [clips,a,b,drive]=await Promise.all([store.clips(),store.get('lastSync'),notes.get('lastSync'),store.get('lastDriveSync')]);
    $('profileClips').textContent=clips.length;
    $('profileNotes').textContent=notebook().length;
    const start=Date.parse(data.joined)||first;
    $('profileDays').textContent=Math.max(1,day(Date.now())-day(start)+1);
    $('profileDays').parentElement.title='自 '+new Date(start).toLocaleDateString('zh-CN')+' 起';
    const last=session?a&&b&&Math.min(a,b):drive;
    $('lastSyncLabel').textContent=session?'上次同步 · 页摘云（Neon）':'上次同步 · 网盘';
    $('lastSync').textContent=last?dateTime(last):'暂无记录';
  }
  function refresh(){
    clearTimeout(timer);
    const rows=inbox(),now=Date.now();
    const count=rows.filter(n=>n.remindAt<=now).length;
    avatar.classList.toggle('due',count>0);
    avatar.title=(session?'已登录':'游客')+' · '+(data.nickname||defaultName)+(count?' · '+count+' 条提醒已到期':' · 账号与同步');
    avatar.setAttribute('aria-label',avatar.title);
    const next=rows.find(n=>n.remindAt>now);
    if(next)timer=setTimeout(()=>{updateDueTimes();refresh()},Math.min(2147483647,next.remindAt-now+20));
    if($('profile').hidden)return;
    stats().catch(handle);
    $('reminderCount').textContent=count?count+' 条到期':rows.length?'共 '+rows.length+' 条':'';
    const list=$('reminders');
    list.replaceChildren();
    if(!rows.length)list.append(element('p','暂无提醒。在记事本中点击铃铛，设置下次跟进时间。'));
    for(const n of rows){
      const row=element('div',null,'taskRow'),link=element('button'),done=element('button','完成','secondary');
      const due=n.remindAt<=now;
      const title=(n.title.trim()||n.text.trim()||'无标题笔记').split('\n')[0];
      link.append(element('strong',title),element('small',(due?'已到期 · ':'')+dateTime(n.remindAt),due?'error':''));
      link.onclick=()=>{show('notes');openTask(n.id)};
      done.title='结束提醒，保留笔记';
      done.onclick=()=>finishTask(n.id,n.remindAt);
      row.append(link,done);
      list.append(row);
    }
  }
  function open(){
    show('profile');
    $('profile').scrollTop=0;
    cancel();
    refresh();
  }
  function cancel(){
    form.hidden=true;
    $('editProfile').hidden=false;
    face($('portrait'),selected());
  }
  function choose(i){
    chosen=i;
    face($('portrait'),i);
    [...$('portraits').children].forEach((el,k)=>el.setAttribute('aria-pressed',String(k===i)));
  }
  for(const [i,name] of names.entries()){
    const button=element('button',null,'portrait');
    button.type='button';
    button.title=name;
    button.setAttribute('aria-label',name);
    face(button,i);
    button.onclick=()=>choose(i);
    $('portraits').append(button);
  }
  $('editProfile').onclick=()=>{
    form.hidden=false;
    $('editProfile').hidden=true;
    $('nickname').value=data.nickname||defaultName.slice(0,24);
    $('profileError').textContent='';
    choose(selected());
    $('nickname').select();
  };
  $('cancelProfile').onclick=cancel;
  form.onsubmit=async e=>{
    e.preventDefault();
    const nickname=$('nickname').value.trim();
    if(!nickname){$('profileError').textContent='请填写昵称';return}
    const value={nickname,zodiac:chosen,version:data.version};
    $('cancelProfile').disabled=$('saveProfile').disabled=true;
    try{
      const result=session?await request(session.token,'profile-save',value):value;
      saved++;
      data={...data,...result};
      await store.put('profile',data);
      cancel();identity();toast('个人资料已保存');
    }catch(e){$('profileError').textContent=e instanceof TypeError?'保存失败，请检查网络后重试。':e.message}
    finally{$('cancelProfile').disabled=$('saveProfile').disabled=false}
  };
  $('profileLink').onclick=open;
  $('profileBack').onclick=account;
  avatar.onclick=()=>avatar.classList.contains('due')?open():account();
  $('goClips').onclick=()=>show('library');
  $('goNotes').onclick=()=>show('notes');
  $('addTask').onclick=()=>{show('notes');$('newNote').click()};
  document.addEventListener('notebook-updated',refresh);
  document.addEventListener('sync-complete',()=>{if(!$('profile').hidden)stats().catch(handle)});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){updateDueTimes();refresh()}});
  window.addEventListener('focus',refresh);
  identity();
  stats().catch(handle);
  if(session)request(session.token,'profile').then(async result=>{
    if(saved||!result.joined)return;
    data=result;
    await store.put('profile',data);
    identity();
    if($('profile').hidden)stats().catch(handle);
  }).catch(()=>{if(!data.joined)$('profileEmail').textContent='暂未取得个人资料，请联网后重开侧栏'});
}

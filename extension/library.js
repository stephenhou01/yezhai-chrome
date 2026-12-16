import {clipHeading,clipSize,preview,searchPattern} from './clip-text.js';
import {isExcerpt} from './excerpt.js';
import { $, action, element, handle, toast, warn, copy } from './ui.js';
import { authorize, dropbox, readLegacyDropbox, DropboxError } from './dropbox.js';
import {syncSelected,enabled,connection,syncStatus,clipTargets,syncAll,resetGuestDropbox} from './destinations.js';
import {pendingClips} from './drives.js';

let versions=[], generation=0, frame;
let vault, auth, remote, clips = [], running = false, state = '';
let controller = new AbortController();
let testing = false, expired = false, testResult, linkAction = '';

export function setupLibrary(local, link) {
  vault = local;
  const updates=new BroadcastChannel('yezhai-clips-'+vault.owner);
  updates.onmessage=()=>reloadClips().catch(handle);
  auth = link;
  if (auth) remote = auth.hosted ? async()=>auth.hosted : dropbox(auth);
  $('redirect').value = chrome.identity.getRedirectURL();
  $('clientId').value = auth?.clientId ?? '';
  $('dropboxGuide').open = !auth;
  updateState();
}

function updateState() {
  const connected = Boolean(auth);
  const busy = Boolean(linkAction);
  const connecting = linkAction === 'connect';
  $('sync').disabled = running || busy;
  $('connect').hidden = connected && !expired;
  $('connect').disabled = busy || running;
  $('connect').textContent = connecting ? '授权中…' : expired ? '重新授权' : '授权 Dropbox';
  $('clientId').disabled = connected || busy;
  $('oldDropbox').closest('details').hidden = !connected || expired || !!auth?.hosted;
  $('oldDropbox').hidden = !connected || expired || !!auth?.hosted;
  $('disconnect').hidden = !connected;
  $('disconnect').disabled = busy;
  $('dropboxTest').disabled = !connected || expired || running || testing || busy;
  const status = $('dropboxStatus');
  if (busy) status.textContent = connecting ? '授权中…' : '断开中…';
  else if (!connected) status.textContent = '未授权';
  else if (expired) status.textContent = '授权已失效';
  else status.textContent = testing ? '正在检查目录…' : testResult?.text || (auth.hosted?'云端托管':'已授权');
  status.dataset.state = busy || !connected || testing ? '' : expired || testResult?.failed ? 'error' : 'ok';
  const progress = connecting ? '正在等待 Dropbox 返回授权结果…' : busy ? '正在断开 Dropbox…' : '';
  $('cloudStatus').textContent = progress || (connected ? state : '尚未连接 Dropbox。');
  connection('dropbox',connected&&!expired?auth.account:null,undefined,expired);
  scheduleProgress();
  syncStatus('dropbox',connected?state:'',state.includes('失败')||expired);
}

// A slow read from an old binding or search must never overwrite a newer view.
document.addEventListener('clip-progress',scheduleProgress);
function scheduleProgress(){
  generation++;
  if(!vault || $('library').hidden || frame)return;
  frame=requestAnimationFrame(()=>{
    frame=null;
    refreshProgress(generation).catch(handle);
  });
}
async function refreshProgress(version){
  const targets=clipTargets();
  const labels=targets.map(t=>t.label).join(' · ');
  let waiting,failed=false;
  try{
    waiting=await pendingClips(vault,versions,targets);
  }catch{
    failed=true;
    waiting=new Map(versions.map(item=>[item.id,['暂时无法读取进度']]));
  }
  if(version!==generation || $('library').hidden)return;
  const outstanding=[...new Set([...waiting.values()].flat())];
  if(!versions.length)for(const target of targets)if(!target.binding)outstanding.push(target.label);
  const state=missing=>!labels?'local':missing?.length?'pending':'done';
  const hint=missing=>!labels?'仅保存在本机，未开启收藏同步':
    missing?.length?'待同步 · '+missing.join(' · '):'已同步至 '+labels;
  const total=$('sync').querySelector('.clipIndicator');
  total.dataset.state=state(outstanding);
  const message=failed?'暂时无法读取同步进度':hint(outstanding);
  $('sync').title=message+(labels?'。约每 10 分钟检查一次，点击可立即同步。':'');
  $('sync').setAttribute('aria-description',message);
  $('status').textContent=clips.length+' 条 · '+(labels||'仅本机')+
    (waiting.size?' · '+waiting.size+' 项待同步':'');
  for(const row of $('results').querySelectorAll('details')){
    const icon=row.querySelector('.clipIndicator');
    const missing=waiting.get(row.dataset.id);
    icon.dataset.state=state(missing);
    icon.title=hint(missing);
    icon.setAttribute('aria-label',icon.title);
  }
}

export async function reloadClips(revealId) {
  const rows=await vault.rows();
  versions=rows.map(({id,deleted})=>({id,deleted}));
  clips=rows.filter(item=>!item.deleted).sort((a,b)=>b.time-a.time);
  updateState();
  if ($('library').hidden)return;
  if(revealId)$('search').value='';
  render();
  if(revealId){
    const item=Array.from($('results').children).find(el=>el.dataset.id===revealId);
    if(!item)return toast('这条收藏已移除或不在当前账号中');
    item.open=true;
    item.scrollIntoView({block:'start'});
  }
}

export async function syncDropbox() {
  if (!auth || expired || linkAction || (!enabled('clip','dropbox')&&!enabled('note','dropbox'))) {state='';updateState();return}
  if (running) return;
  running = true;
  state = '正在同步 Dropbox…';
  updateState();
  const { signal } = controller;
  try {
    if (!navigator.onLine) throw Error('已离线，联网后重试');
    await navigator.locks.request('yez-sync', { signal }, async () => {
      const current = auth.hosted?auth:await vault.read('dropbox');
      if (current?.refresh !== auth?.refresh) throw Error('连接已变更，请重新打开侧栏。');
      if(await syncSelected('dropbox',()=>remote(signal),current.account,enabled('clip','dropbox')))
        await reloadClips();
    });
    state = 'Dropbox 已同步 · ' + new Date().toLocaleTimeString('zh-CN');
  } catch (e) {
    if (signal.aborted) return;
    if (e.name === 'AuthorizationError') expired = true;
    state = e.name === 'OperationError' ? '云端密文未通过校验，已停止同步。' : e.message;
    if (!signal.aborted && !$('chat').hidden) toast('Dropbox 尚未同步，请在「收藏」查看状态。');
  } finally {
    running = false;
    updateState();
  }
}

$('sync').onclick = () => {
  if(!['cloud','baidu','dropbox'].some(p=>enabled('clip',p)||enabled('note',p)))return $('librarySettings').click();
  syncAll();
  toast('已请求同步已开启的内容');
};
$('dropboxTest').onclick = async () => {
  const { signal } = controller;
  testing = true;
  updateState();
  try {
    const cloud = await remote(signal);
    await cloud.test();
    if (!signal.aborted) testResult = {text:'已授权 · 应用目录可读取'};
  } catch (e) {
    if (signal.aborted) return;
    if (e.name === 'AuthorizationError') {
      expired = true;
      state = e.message;
    }
    testResult = {failed:true, text:e.message};
  } finally {
    testing = false;
    updateState();
  }
};
$('copyRedirect').onclick = () => copy($('redirect').value, $('copyRedirect'));
$('connect').onclick = connectDropbox;
async function connectDropbox() {
  const key = auth?.clientId ?? $('clientId').value.trim();
  if (!/^[a-z0-9_-]{6,64}$/i.test(key)) return warn('请填写 Dropbox 开发者应用的 App key，非登录密码。');
  linkAction = 'connect';
  updateState();
  let grant;
  try {
    grant = await authorize(key, $('redirect').value, controller.signal);
    if(vault.owner==='guest' && auth?.account!==grant.account)await resetGuestDropbox(grant.account);
    await vault.write('dropbox', grant);
    auth = grant;
    expired = false;
    testResult = null;
    $('dropboxGuide').open = false;
    remote = dropbox(auth);
  } catch (e) {
    $('dropboxGuide').open = true;
    if (grant) return warn('Dropbox 已授权，但无法在本机加密保存凭证。请检查本机存储空间后重新授权。');
    return warn(e instanceof DropboxError ? e.message : '未能完成 Dropbox 授权。请重新打开侧栏后再试。');
  } finally {
    linkAction = '';
    updateState();
  }
}
$('disconnect').onclick = async () => {
  linkAction = 'disconnect';
  updateState();
  controller.abort();
  controller = new AbortController();
  try {
    if(auth.hosted)await vault.put('paused:'+auth.revision,true);
    else await vault.write('dropbox', null);
    auth = remote = testResult = null;
    expired = false;
    state = '';
    $('dropboxGuide').open = true;
    toast('已在本机断开，托管凭证需在账号中移除。');
  } catch (e) { handle(e); }
  finally { linkAction = ''; updateState(); }
};

// Keep literal page text out of HTML parsing, including search matches.
function highlight(node,text,pattern){
  if(!pattern){node.append(text);return node}
  let offset=0;
  let start=-1;
  for(const match of text.matchAll(new RegExp(pattern.source,'giu'))){
    if(start<0 || match.index!==offset){
      if(start>=0)node.append(element('mark',text.slice(start,offset)));
      if(match.index>offset)node.append(text.slice(offset,match.index));
      start=match.index;
    }
    offset=match.index+match[0].length;
  }
  if(start>=0)node.append(element('mark',text.slice(start,offset)));
  node.append(text.slice(offset));
  return node;
}
function showDetail(details,item,excerpt,pattern){
  const hasURL=/^https?:\/\//i.test(item.url);
  if(!excerpt && item.question)details.append(highlight(element('p',null,'clipQuestion'),item.question,pattern));
  if(item.quote)details.append(highlight(element('blockquote'),item.quote,pattern));
  if(!excerpt)details.append(highlight(element('div',null,'answer'),item.answer,pattern));
  if(item.title||hasURL){
    const source=element('dl',null,'clipSource');
    for(const [label,value] of [['网页标题',item.title],['网址',hasURL&&item.url]]){
      if(value)source.append(element('dt',label),highlight(element('dd'),value,pattern));
    }
    details.append(source);
  }
  const buttons=element('div',null,'clipActions');
  const remove = action('删除', null, () => {
    $('confirmDelete').showModal();
    $('deleteNow').onclick = async () => {
      $('confirmDelete').close();
      try {
        await vault.save(item.id, {deleted:true});
        document.dispatchEvent(new CustomEvent('unsaved', {detail:item.id}));
        await reloadClips();
      } catch (e) { handle(e); }
    };
  });
  remove.className = 'danger';
  buttons.append(action(excerpt?'复制原文':'复制','copy',()=>copy(excerpt?item.quote:item.answer)));
  if(hasURL){
    buttons.append(action('复制网址',null,()=>copy(item.url)));
    const link=element('a','打开网页 ↗');
    link.href=item.url;
    link.target='_blank';
    link.rel='noopener noreferrer';
    buttons.append(link);
  }
  buttons.append(remove);
  details.append(buttons);
}

const displayInfo=new WeakMap();
function render() {
  const pattern=searchPattern($('search').value);
  const expanded = new Set([...$('results').querySelectorAll('details[open]')].map(node => node.dataset.id));
  const list = document.createDocumentFragment();
  for (const item of clips) {
    if(!displayInfo.has(item))displayInfo.set(item,{heading:clipHeading(item),size:clipSize(item)});
    const {heading,size}=displayInfo.get(item);
    const snippet=preview(item,heading,pattern);
    if(!snippet)continue;
    const details = element('details');
    details.dataset.id = item.id;
    const excerpt=isExcerpt(item);
    if(excerpt)details.className='excerpt';
    const summary = element('summary');
    const indicator=element('span',null,'clipIndicator');
    indicator.setAttribute('role','img');
    const title=highlight(element('strong',null,'clipHeading'),heading,pattern);
    title.title=heading;
    const description=element('span',null,'excerptPreview');
    if(snippet.late)description.classList.add('context');
    if(snippet.label)description.append(element('span',snippet.label,'matchField'));
    highlight(description,snippet.text,pattern);
    const meta=element('small');
    meta.append(new Date(item.time).toLocaleDateString('zh-CN'));
    if(item.model)meta.append(' · ',highlight(element('span'),item.model,pattern));
    const length=element('span',size.label,size.over?'clipSize over':'clipSize');
    length.title='按选文和回答计数，不含空白。超过 1000 字仍完整保存。';
    meta.append(' · ',length);
    summary.append(indicator,title,description,meta);
    details.append(summary);
    // Only build the full highlighted body when it is needed.
    const expand=()=>{
      if(details.open&&details.childElementCount===1)showDetail(details,item,excerpt,pattern);
    };
    details.ontoggle=expand;
    if(expanded.has(item.id)){details.open=true;expand()}
    list.append(details);
  }
  $('searchCount').hidden=!pattern;
  $('searchCount').textContent=pattern?(list.childElementCount?'找到 '+list.childElementCount+' 条收藏':'没有找到相关收藏'):'';
  if (!list.childElementCount && !pattern) list.append(element('p','选中网页文字或查看回答时，点「收藏」保存到这里。'));
  $('results').replaceChildren(list);
  scheduleProgress();
}
$('search').oninput = render;

export async function saveClip(clip) {
  const id = crypto.randomUUID();
  await vault.save(id, clip);
  toast('已收藏 · '+clipSize(clip).label);
  await reloadClips();
  return id;
}

$('oldDropbox').onclick=async()=>{
  const password=$('oldDropboxPassword').value;
  if(!password)return warn('请输入旧主密码。');
  $('oldDropboxPassword').value='';
  try {
    const items=await readLegacyDropbox(await remote(controller.signal),password);
    if(!confirm('合并旧版 Dropbox 的 '+items.length+' 条收藏和删除记录？已开启的同步服务将收到这些变化。'))return;
    await vault.merge(items);
    await reloadClips();
  }catch{warn('导入失败，请检查旧主密码、网盘文件及连接。')}
};

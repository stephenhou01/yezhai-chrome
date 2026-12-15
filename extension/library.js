import { $, action, element, handle, toast, warn, copy, decorate } from './ui.js';
import { authorize, dropbox, readLegacyDropbox, DropboxError } from './dropbox.js';
import {syncSelected,enabled,connection,syncStatus} from './destinations.js';

let vault, auth, remote, clips = [], running = false, repeat = false, state = '';
let controller = new AbortController();
let testing = false, expired = false, testResult, linkAction = '';

export function setupLibrary(local, link) {
  vault = local;
  auth = link;
  if (auth) remote = auth.hosted ? async()=>auth.hosted : dropbox(auth);
  $('redirect').value = chrome.identity.getRedirectURL();
  $('clientId').value = auth?.clientId ?? '';
  $('dropboxGuide').open = !auth;
  updateState();
  if (auth) startSync();
}

function updateState() {
  const connected = Boolean(auth);
  const busy = Boolean(linkAction);
  const connecting = linkAction === 'connect';
  $('sync').disabled = running || busy;
  $('sync').textContent = '立即同步';
  decorate($('sync'),'sync');
  $('connect').hidden = connected && !expired;
  $('connect').disabled = busy || running;
  $('connect').textContent = connecting ? '授权中…' : expired ? '重新授权' : enabled('clip','dropbox')?'授权并同步收藏':'授权 Dropbox';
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
  connection('dropbox',connected&&!expired?auth.account:null);
  const targets=['cloud','dropbox','baidu'].filter(p=>enabled('clip',p)&&(p!=='dropbox'||connected)).map(p=>({cloud:'页摘云',dropbox:'Dropbox',baidu:'百度网盘'})[p]);
  $('status').textContent = clips.length+' 条 · '+(targets.join(' · ')||'仅本机');
  syncStatus('dropbox',connected?state:'',state.includes('失败')||expired);
}

export async function reloadClips() {
  clips = await vault.clips();
  updateState();
  if (!$('library').hidden) render();
}

export function startSync() {
  document.dispatchEvent(new Event('cloud-sync'));
  document.dispatchEvent(new Event('drive-sync'));
}
document.addEventListener('drive-sync',syncDropbox);
async function syncDropbox() {
  if (!auth || expired || linkAction || (!enabled('clip','dropbox')&&!enabled('note','dropbox'))) {state='';updateState();return}
  if (running) { repeat = true; return; }
  running = true;
  state = '正在同步 Dropbox…';
  updateState();
  const { signal } = controller;
  try {
    if (!navigator.onLine) throw Error('已离线，联网后重试');
    await navigator.locks.request('yez-sync', { signal }, async () => {
      const current = auth.hosted?auth:await vault.read('dropbox');
      if (current?.refresh !== auth?.refresh) throw Error('连接已变更，请重新打开侧栏。');
      const cloud = await remote(signal);
      if(await syncSelected('dropbox',cloud,current.account,enabled('clip','dropbox')))
        document.dispatchEvent(new Event('cloud-sync'));
    });
    state = 'Dropbox 已同步 · ' + new Date().toLocaleTimeString('zh-CN');
  } catch (e) {
    if (signal.aborted) return;
    if (e.name === 'AuthorizationError') expired = true;
    state = e.name === 'OperationError' ? '云端密文未通过校验，已停止同步。' : e.message;
    if (!signal.aborted && !$('chat').hidden) toast('Dropbox 尚未同步，请在「收藏」查看状态。');
  } finally {
    running = false;
    await reloadClips().catch(handle);
    if (repeat) { repeat = false; syncDropbox(); }
  }
}

window.addEventListener('online', syncDropbox);
setInterval(() => { if (auth && !running) syncDropbox(); }, 300000);
$('sync').onclick = () => {
  if(!enabled('clip','cloud')&&!enabled('clip','baidu')&&!(auth&&enabled('clip','dropbox')))return $('librarySettings').click();
  startSync();
  toast('已请求同步，进度见同步设置');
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
  startSync();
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

function render() {
  const search = $('search').value.toLocaleLowerCase().trim();
  const expanded = new Set([...$('results').querySelectorAll('details[open]')].map(node => node.dataset.id));
  const list = document.createDocumentFragment();
  for (const item of clips) {
    if (search && ![item.title,item.url,item.question,item.answer,item.quote,item.model].join(' ').toLocaleLowerCase().includes(search)) continue;
    const details = element('details');
    details.dataset.id = item.id;
    details.open = expanded.has(item.id);
    const summary = element('summary', item.question.slice(0,100));
    summary.append(element('small', `${new Date(item.time).toLocaleDateString('zh-CN')} · ${item.model}`));
    details.append(summary);
    if (item.question.length > 100) details.append(element('p',item.question));
    if (item.quote) details.append(element('blockquote',item.quote));
    details.append(element('div',item.answer,'answer'));
    if (/^https?:\/\//i.test(item.url)) {
      const link = element('a',item.title || item.url);
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      details.append(link);
    }
    const remove = action('删除', null, () => {
      $('confirmDelete').showModal();
      $('deleteNow').onclick = async () => {
        $('confirmDelete').close();
        try {
          await vault.save(item.id, {deleted:true});
          document.dispatchEvent(new CustomEvent('unsaved', {detail:item.id}));
          await reloadClips();
          startSync();
        } catch (e) { handle(e); }
      };
    });
    remove.className = 'danger';
    details.append(action('复制','copy',() => copy(item.answer)), remove);
    list.append(details);
  }
  if (!list.childElementCount) list.append(element('p',search ? '没有找到相关收藏' : '点击回答下方的「收藏」，在这里查看。'));
  $('results').replaceChildren(list);
}
$('search').oninput = render;

export async function saveClip(clip) {
  const id = crypto.randomUUID();
  await vault.save(id, clip);
  toast('已收藏在本机');
  await reloadClips();
  startSync();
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
    startSync();
  }catch{warn('导入失败，请检查旧主密码、网盘文件及连接。')}
};

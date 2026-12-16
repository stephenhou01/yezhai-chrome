import { $, copy } from './ui.js';
import { authorize, testBaidu, upload, uploadTestFile, baiduDrive } from './baidu.js';
import {syncAll,snapshotSource,signedIn,syncSelected,enabled,connection,syncStatus,registerBaiduChange,setDrive} from './destinations.js';
import {legacyKey} from './vault.js';
import { plainSnapshot, readSnapshot, missingClips, EmptyLibraryError } from './snapshot.js';
import { reloadClips } from './library.js';

const date = time => new Date(time).toLocaleString('zh-CN', {hour12:false});

export function setupBackup(vault, auth) {
  const redirect = chrome.identity.getRedirectURL('baidu');
  $('baiduRedirect').value = redirect;
  $('copyBaiduRedirect').onclick = () => copy(redirect, $('copyBaiduRedirect'));
  $('baiduGuide').open = !auth;
  let working = false;
  const persist=()=>auth.hosted?vault.put('drive:'+auth.revision,{sync:auth.sync,last:auth.last}):vault.write('baidu',auth);


  function render() {
    const expired = auth && Date.now() >= auth.expiresAt;
    $('baiduStatus').textContent = !auth ? '未授权' : expired ? '授权已失效' : auth.renewable?'云端托管 · 自动续期':auth.hosted?'云端托管 · '+date(auth.expiresAt)+' 到期':`已授权 · ${date(auth.expiresAt)} 到期`;
    $('baiduStatus').dataset.state = !auth ? '' : expired ? 'error' : 'ok';
    $('baiduTest').disabled = working || !auth || expired;
    $('baiduFields').hidden = Boolean(auth);
    $('baiduConnect').hidden = Boolean(auth && !expired);
    $('baiduConnect').textContent = expired ? '重新授权' : '授权百度网盘';
    $('baiduDisconnect').hidden = !auth;
    $('baiduSync').hidden=!auth || expired;
    $('baiduSync').disabled=working;
    connection('baidu',!expired&&auth?.binding,!!auth?.sync&&!expired,expired&&auth.sync);
    $('baiduSync').textContent=auth?.sync&&enabled('note','baidu')?'暂停百度同步':'同步收藏和记事本';
    $('baiduRun').hidden=!(auth?.sync||enabled('note','baidu')) || expired;
    $('baiduRun').disabled=working;
    $('backupNow').hidden = !auth || expired;
    $('baiduFolder').textContent = auth?.shared?'邀请人网盘，仅接收备份':auth ? `备份目录：我的应用数据 / ${auth.appName}` : '';
    $('baiduLast').textContent = auth?.last ? `上次备份：${date(auth.last.time)} · ${auth.last.count} 条\n${auth.last.name}` : '';
    for (const id of ['baiduKey','baiduName','baiduConnect','baiduDisconnect','backupNow']) $(id).disabled = working;
  }
  render();
  setInterval(() => {
    if (auth && Date.now() >= auth.expiresAt && $('baiduConnect').hidden) render();
  }, 30000);
  $('baiduTab').addEventListener('click', render);

  function operation(id, wait, run) {
    const execute=async () => {
      if (working) return;
      working = true;
      render();
      const result = $('baiduResult');
      const anchor = id === 'baiduTest' ? $('baiduTest').parentElement : $('baiduDisconnect');
      anchor.after(result);
      result.dataset.state = '';
      result.textContent = wait;
      try {
        result.textContent = await navigator.locks.request('yez-baidu', async () => {
          const current = auth?.hosted?auth:await vault.read('baidu');
          if (current?.token !== auth?.token) throw Error('百度网盘连接已在其他窗口变更，请重新打开侧栏。');
          try { return await run(); }
          catch (e) {
            if (auth && e.name === 'AuthorizationError') {
              auth.expiresAt = 0;
              await persist();
            }
            throw e;
          }
        });
        result.dataset.state = 'ok';
      } catch (e) {
        if (e instanceof EmptyLibraryError) {
          result.textContent = '';
          $('emptyBackup').showModal();
          return;
        }
        result.dataset.state = 'error';
        result.textContent = e.name === 'OperationError' ? '本地加密数据未通过校验。' : e.message;
      } finally {
        if(id==='baiduRun')syncStatus('baidu',result.textContent,result.dataset.state==='error');
        working = false; render();
      }
    };
    $(id).onclick=id==='baiduRun'?syncAll:execute;
    return execute;
  }
  function autoSync(){
    if(!auth)return;
    if((auth.sync||enabled('note','baidu')) && Date.now()<auth.expiresAt){
      return runDrive();
    }
  }
  registerBaiduChange(async(on,binding)=>{
    await navigator.locks.request('yez-baidu',async()=>{
      if(!auth||auth.binding!==binding||(!auth.hosted&&(await vault.read('baidu'))?.binding!==binding))
        throw Error('网盘连接已变更，请重新打开侧栏。');
      await vault.commitDrive('baidu',binding,on,auth);
      auth.sync=on;
    });
  });
  document.addEventListener('baidu-options',render);
  $('baiduSync').onclick=()=>setDrive('baidu',!(auth?.sync&&enabled('note','baidu')));
  const runDrive=operation('baiduRun','正在同步百度网盘…',async()=>{
    const current=auth.hosted?await vault.get('drive:'+auth.revision)||auth:await vault.read('baidu');
    syncStatus('baidu','正在同步…');
    const changed=await syncSelected('baidu',()=>auth.hosted||baiduDrive(auth),auth.binding,!!current?.sync);
    if(changed)await reloadClips();
    return '已同步 · '+date(Date.now());
  });
  operation('baiduConnect', '等待百度网盘授权…', async () => {
    const grant = await authorize(auth?.clientId ?? $('baiduKey').value.trim(), auth?.appName ?? $('baiduName').value.trim(), redirect);
    grant.binding=crypto.randomUUID();
    await vault.write('baidu', grant);
    await vault.put('preferHostedBaidu',false);
    auth = grant;
    $('baiduKey').value = $('baiduName').value = '';
    $('baiduGuide').open = false;
    return '授权成功，尚未上传文件。';
  });
  operation('baiduTest', '正在检查应用目录…', async () => {
    if(auth.hosted)await auth.hosted.test();
    else await testBaidu(auth);
    return '目录读取正常，未测试上传权限。';
  });
  operation('backupNow', '正在上传明文备份，请保持侧栏打开…', async () => {
    if (!navigator.onLine) throw Error('当前离线，联网后请再次备份。');
    const backup = await plainSnapshot(await snapshotSource());
    const name = auth.hosted?await auth.hosted.backup(backup.file):await upload(auth, backup);
    auth.last = {time:backup.time, count:backup.count, name};
    await persist();
    return `已备份 ${backup.count} 条收藏。`;
  });
  operation('baiduUploadTest', '正在上传测试文件，请保持侧栏打开…', async () => {
    if (!navigator.onLine) throw Error('当前离线，联网后请再次测试。');
    const name = auth.hosted?await auth.hosted.testUpload():await uploadTestFile(auth);
    return `上传测试成功，未备份收藏。可在百度网盘删除测试文件：${name}`;
  });
  operation('baiduDisconnect', '正在断开…', async () => {
    if(auth.hosted)await vault.put('paused:'+auth.revision,true);
    else await vault.write('baidu', null);
    auth = null;
    $('baiduGuide').open = true;
    return '已在本机断开，托管凭证需在账号中移除。';
  });

  $('exportLocal').onclick=async()=>{
    try{
      const {name,file}=await plainSnapshot(vault);
      const download=document.createElement('a');
      download.href=URL.createObjectURL(file);
      download.download=name;
      download.click();
      setTimeout(()=>URL.revokeObjectURL(download.href),30000);
    }catch(e){$('restoreResult').textContent=e.message}
  };
  const fileInput = $('restoreFile');
  const result = $('restoreResult');
  const dialog = $('confirmRestore');
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    if (!file) return;
    fileInput.value = '';
    fileInput.disabled = true;
    result.dataset.state = '';
    result.textContent = '正在本机校验备份…';
    try {
      const password=$('backupPassword').value;
      $('backupPassword').value='';
      const saved=await readSnapshot({cloudKey:marker=>legacyKey(password,marker)},file);
      const missing = missingClips(saved.clips, await vault.clips());
      if (!missing.length) {
        result.textContent = '本机已有全部收藏，无需恢复。';
        return;
      }
      $('restoreInfo').textContent = `${date(saved.time)} 的备份共 ${saved.clips.length} 条，将新增 ${missing.length} 条。`;
      dialog.returnValue = '';
      dialog.showModal();
      $('restoreNow').onclick = () => dialog.close('restore');
      await new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
      if (dialog.returnValue !== 'restore') {
        result.textContent = '已取消，未修改收藏。';
        return;
      }
      result.textContent = '正在恢复…';
      const count = await navigator.locks.request('yez-sync', async () => {
        const additions = missingClips(missing, await vault.clips());
        await vault.restore(additions);
        return additions.length;
      });
      await reloadClips();
      result.dataset.state = 'ok';
      result.textContent = `已恢复 ${count} 条收藏。`;
    } catch (e) {
      result.dataset.state = 'error';
      result.textContent = e.message;
    } finally { fileInput.disabled = false; }
  };
  return autoSync;
}

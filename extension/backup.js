import { $, copy } from './ui.js';
import { authorize, testBaidu, upload, uploadTestFile } from './baidu.js';
import { snapshot, readSnapshot, missingClips, EmptyLibraryError } from './snapshot.js';
import { reloadClips, startSync } from './library.js';

const date = time => new Date(time).toLocaleString('zh-CN', {hour12:false});

export function setupBackup(vault, auth) {
  const redirect = chrome.identity.getRedirectURL('baidu');
  $('baiduRedirect').value = redirect;
  $('copyBaiduRedirect').onclick = () => copy(redirect, $('copyBaiduRedirect'));
  $('baiduGuide').open = !auth;
  let working = false;

  function render() {
    const expired = auth && Date.now() >= auth.expiresAt;
    $('baiduStatus').textContent = !auth ? '未授权' : expired ? '授权已失效' : `已授权 · ${date(auth.expiresAt)} 到期`;
    $('baiduStatus').dataset.state = !auth ? '' : expired ? 'error' : 'ok';
    $('baiduTest').disabled = working || !auth || expired;
    $('baiduFields').hidden = Boolean(auth);
    $('baiduConnect').hidden = Boolean(auth && !expired);
    $('baiduConnect').textContent = expired ? '重新授权' : '授权百度网盘';
    $('baiduDisconnect').hidden = !auth;
    $('backupNow').hidden = !auth || expired;
    $('baiduFolder').textContent = auth ? `备份目录：我的应用数据 / ${auth.appName}` : '';
    $('baiduLast').textContent = auth?.last ? `上次备份：${date(auth.last.time)} · ${auth.last.count} 条\n${auth.last.name}` : '';
    for (const id of ['baiduKey','baiduName','baiduConnect','baiduDisconnect','backupNow']) $(id).disabled = working;
  }
  render();
  setInterval(() => {
    if (auth && Date.now() >= auth.expiresAt && $('baiduConnect').hidden) render();
  }, 30000);
  $('baiduTab').addEventListener('click', render);

  function operation(id, wait, run) {
    $(id).addEventListener('click', async () => {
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
          const current = await vault.read('baidu');
          if (current?.token !== auth?.token) throw Error('百度网盘连接已在其他窗口变更，请重新打开侧栏。');
          try { return await run(); }
          catch (e) {
            if (auth && e.name === 'AuthorizationError') {
              auth.expiresAt = 0;
              await vault.write('baidu', auth);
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
      } finally { working = false; render(); }
    });
  }
  operation('baiduConnect', '等待百度网盘授权…', async () => {
    const grant = await authorize(auth?.clientId ?? $('baiduKey').value.trim(), auth?.appName ?? $('baiduName').value.trim(), redirect);
    await vault.write('baidu', grant);
    auth = grant;
    $('baiduKey').value = $('baiduName').value = '';
    $('baiduGuide').open = false;
    return '授权成功，尚未上传文件。';
  });
  operation('baiduTest', '正在检查应用目录…', async () => {
    await testBaidu(auth);
    return '目录读取正常，未测试上传权限。';
  });
  operation('backupNow', '正在加密并上传，请保持侧栏打开…', async () => {
    if (!navigator.onLine) throw Error('当前离线，联网后请再次备份。');
    const backup = await snapshot(vault);
    const name = await upload(auth, backup);
    auth.last = {time:backup.time, count:backup.count, name};
    await vault.write('baidu', auth);
    return `已加密备份 ${backup.count} 条收藏。`;
  });
  operation('baiduUploadTest', '正在上传测试文件，请保持侧栏打开…', async () => {
    if (!navigator.onLine) throw Error('当前离线，联网后请再次测试。');
    const name = await uploadTestFile(auth);
    return `上传测试成功，未备份收藏。可在百度网盘删除测试文件：${name}`;
  });
  operation('baiduDisconnect', '正在断开…', async () => {
    await vault.write('baidu', null);
    auth = null;
    $('baiduGuide').open = true;
    return '本机授权已清除，网盘中的备份不受影响。';
  });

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
      const saved = await readSnapshot(vault, file);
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
      if (count) startSync();
    } catch (e) {
      result.dataset.state = 'error';
      result.textContent = e.message;
    } finally { fileInput.disabled = false; }
  };
}

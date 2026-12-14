import { base64, encrypt, decrypt, getHeader, allRows, replaceIfCurrent } from './vault.js';

const api = 'https://api.dropboxapi.com';
const files = 'https://content.dropboxapi.com/2/files/';
const markerName = 'yez-v1.json';
const clipPath = /^yez-([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.json$/;
const encode = bytes => base64(bytes).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));

const tokenURL = api + '/oauth2/token';
const scopes = ['files.metadata.read', 'files.content.read', 'files.content.write'];

export class DropboxError extends Error {}

function oauthError(reason) {
  switch (reason) {
    case 'access_denied': return new DropboxError('Dropbox 未获同意。若要连接，请重新授权并在 Dropbox 点击 Allow（允许）。');
    case 'invalid_scope': return new DropboxError('Dropbox 文件权限不全。请在 Permissions 勾选配置说明中的三项权限，点击 Submit 后重新授权。');
    case 'invalid_client':
    case 'unauthorized_client': return new DropboxError('Dropbox 未接受应用身份。请核对 Settings 中的 App key，并确认 OAuth 2 下已开启 Allow public clients。');
    case 'redirect_uri_mismatch': return new DropboxError('Dropbox 回调地址不匹配。请在 Redirect URIs 添加完整地址，保留结尾的 /，不要加 baidu。');
    case 'invalid_grant': return new DropboxError('Dropbox 未接受本次授权码，可能已过期或已使用。请从页摘重新发起授权。');
    default: return new DropboxError('Dropbox 未批准本次授权。请核对 Settings → OAuth 2 中的 Allow public clients 和 Redirect URIs 后再试。');
  }
}

async function call(url, options, signal) {
  const exchanging = url === tokenURL && options.body.get('grant_type') === 'authorization_code';
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel, {once:true});
  const timer = setTimeout(cancel, 30000);
  try {
    const response = await fetch(url, { ...options, method:'POST', redirect:'error', credentials:'omit', cache:'no-store', signal:controller.signal });
    if (!response.ok) {
      if (exchanging && [400,401,403].includes(response.status)) {
        const data = await response.json().catch(() => null);
        throw oauthError(data?.error);
      }
      if (response.status === 409) throw Error('Dropbox 版本有变动，请再同步一次。');
      if (response.status === 401 || (response.status === 400 && url === tokenURL)) throw new DOMException('Dropbox 授权已失效，请重新授权。','AuthorizationError');
      if (response.status === 403) throw Error('Dropbox 权限不足，请检查应用的文件读取、写入和元数据权限。');
      throw new DropboxError(`Dropbox 请求失败（${response.status}），请稍后再试。`);
    }
    if (Number(response.headers.get('content-length')) > 5_000_000) throw Error('Dropbox 单条记录过大，已停止同步。');
    return await response.json();
  } catch (e) {
    if (exchanging && e.name === 'SyntaxError') throw new DropboxError('Dropbox 授权服务返回的内容无效，请检查网络后重试。');
    if (e.name === 'AbortError' || e.name === 'TypeError') {
      if (exchanging) throw new DropboxError('已收到授权回调，但无法连接 api.dropboxapi.com 完成授权。请检查网络后重新授权。');
      throw Error('Dropbox 连接中断，稍后会重试。');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

function token(client_id, data, signal) {
  return call(tokenURL, { body:new URLSearchParams({client_id, ...data}) }, signal);
}

export async function authorize(clientId, redirect, signal) {
  const state = random(), verifier = random();
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const params = new URLSearchParams({ client_id:clientId, response_type:'code', redirect_uri:redirect,
    code_challenge:challenge, code_challenge_method:'S256', state, token_access_type:'offline', scope:scopes.join(' ') });
  let response;
  try {
    response = new URL(await chrome.identity.launchWebAuthFlow({ url:'https://www.dropbox.com/oauth2/authorize?' + params, interactive:true }));
  } catch (e) {
    switch (e.message) {
      case 'The user did not approve access.':
        throw new DropboxError('Dropbox 授权窗口已关闭，页摘未收到回调。若窗口中有报错，请按报错核对配置；否则请重新授权并点击 Allow（允许）。');
      case 'Authorization page could not be loaded.':
        throw new DropboxError('Chrome 无法加载 Dropbox 授权页。请先在同一浏览器确认能打开 www.dropbox.com 并登录。');
      case 'Cannot create a window.':
        throw new DropboxError('Chrome 无法打开 Dropbox 授权窗口。请在普通浏览窗口中重新打开页摘后重试。');
      default:
        throw new DropboxError('Chrome 未返回有效的 Dropbox 授权结果。请重试并留意弹窗中的错误文字。');
    }
  }
  if (response.origin + response.pathname !== redirect) throw oauthError('redirect_uri_mismatch');
  const query = response.searchParams;
  if (query.get('state') !== state) throw new DropboxError('Dropbox 回调与本次授权请求不匹配，已停止连接。请从页摘重新授权。');
  if (query.has('error')) throw oauthError(query.get('error'));
  const code = query.get('code');
  if (!code) throw new DropboxError('Dropbox 回调中缺少授权码，请重新授权。');
  const grant = await token(clientId, { grant_type:'authorization_code', code, code_verifier:verifier, redirect_uri:redirect }, signal);
  if (typeof grant?.refresh_token !== 'string' || !grant.refresh_token) throw new DropboxError('Dropbox 未返回离线授权凭证，无法持续同步。请检查应用设置后重新授权。');
  const granted = grant.scope?.split(' ');
  if (granted && !scopes.every(scope => granted.includes(scope))) throw oauthError('invalid_scope');
  return { clientId, refresh:grant.refresh_token, account:crypto.randomUUID() };
}

export function dropbox(auth) {
  let access, expires = 0;
  return async signal => {
    if (Date.now() >= expires) {
      const grant = await token(auth.clientId, { grant_type:'refresh_token', refresh_token:auth.refresh }, signal);
      access = grant.access_token;
      expires = Date.now() + (grant.expires_in - 60) * 1000;
    }
    const authHeader = { Authorization:'Bearer ' + access };
    const list = (path, data) => call(api + '/2/files/' + path, {
      headers:{ ...authHeader, 'Content-Type':'application/json' }, body:JSON.stringify(data)
    }, signal);
    return {
      async test() {
        const data = await list('list_folder', { path:'', limit:1 });
        if (!Array.isArray(data?.entries)) throw Error('Dropbox 未返回有效的目录信息。');
      },
      async list() {
        const index = new Map();
        let page = await list('list_folder', { path:'' });
        while (true) {
          for (const file of page.entries) {
            if (file['.tag'] === 'file' && (file.name === markerName || clipPath.test(file.name))) index.set(file.name, file);
          }
          if (!page.has_more) return index;
          page = await list('list_folder/continue', {cursor:page.cursor});
        }
      },
      read(file) {
        if (file.size > 5_000_000) throw Error('云端文件过大，已暂停同步。');
        return call(files + 'download', { headers:{ ...authHeader, 'Dropbox-API-Arg':JSON.stringify({path:'/' + file.name, rev:file.rev}) } }, signal);
      },
      write(name, payload, rev) {
        const args = { path:'/' + name, mode:rev ? { '.tag':'update', update:rev } : 'add', autorename:false, strict_conflict:true, mute:true };
        return call(files + 'upload', { headers:{ ...authHeader, 'Dropbox-API-Arg':JSON.stringify(args), 'Content-Type':'application/octet-stream' }, body:JSON.stringify(payload) }, signal);
      }
    };
  };
}

export async function sync(vault, cloud, account) {
  const files = await cloud.list();
  const marker = files.get(markerName);
  let key;
  if (!marker) {
    if (files.size) throw Error('Dropbox 缺少密钥校验文件，未覆盖已有数据。');
    await cloud.write(markerName, await getHeader());
    key = vault.key;
  } else {
    const header = await cloud.read(marker);
    try {
      key = await vault.cloudKey(header);
      await decrypt(key, 'check', header.check);
    } catch { throw Error('Dropbox 使用不同主密码或校验文件已损坏，已停止同步，未覆盖任何收藏。'); }
  }
  const rows = new Map((await allRows()).map(r => [r.id, r]));
  for (const [name, file] of files) {
    if (name === markerName) continue;
    const id = clipPath.exec(name)[1];
    const row = rows.get(id);
    if (row?.rev === file.rev && row.account === account) { rows.delete(id); continue; }
    const incoming = await decrypt(key, id, await cloud.read(file));
    if (!incoming.deleted && (typeof incoming.question !== 'string' || typeof incoming.answer !== 'string' || !Number.isFinite(incoming.time))) throw Error('无效的云端收藏。');
    // Entries are immutable. An encrypted deletion always wins over an older copy.
    if (row && !incoming.deleted && (await decrypt(vault.key, id, row.box)).deleted) continue;
    const box = await encrypt(vault.key, id, incoming);
    await replaceIfCurrent(row, {id, box, account, rev:file.rev});
    rows.delete(id);
  }
  for (const row of rows.values()) {
    const name = `yez-${row.id}.json`;
    const data = await decrypt(vault.key, row.id, row.box);
    const uploaded = await cloud.write(name, await encrypt(key, row.id, data), files.get(name)?.rev);
    await replaceIfCurrent(row, {...row, account, rev:uploaded.rev});
  }
}

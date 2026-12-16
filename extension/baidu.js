import { md5 } from './md5.js';

const fileAPI = 'https://pan.baidu.com/rest/2.0/xpan/file';
const pcsAPI = 'https://d.pcs.baidu.com/rest/2.0/pcs/file';
const partSize = 4 * 1024 * 1024;
const expired = () => new DOMException('百度网盘授权已失效，请重新授权。', 'AuthorizationError');

export async function authorize(clientId, appName, redirect, mode="token") {
  if (!/^[a-z0-9_-]{6,128}$/i.test(clientId)) throw Error('请填写百度网盘应用的 AppKey。');
  if (!/^[\p{Script=Han}a-z0-9 _-]{1,12}$/iu.test(appName)) throw Error('请填写控制台中的应用名称（1–12 字）。');
  const state = crypto.randomUUID();
  const params = new URLSearchParams({response_type:mode, client_id:clientId, redirect_uri:redirect, scope:'basic,netdisk', state});
  let result;
  try {
    result = new URL(await chrome.identity.launchWebAuthFlow({
      url:'https://openapi.baidu.com/oauth/2.0/authorize?' + params, interactive:true
    }));
  } catch (e) {
    switch (e.message) {
      case 'The user did not approve access.':
        throw Error('授权窗口已关闭或未同意授权。若百度提示 redirect_uri_mismatch，请核对同一 AppKey 下的回调地址，修改满 1 小时后再试。');
      case 'Authorization page could not be loaded.':
        throw Error('Chrome 无法加载百度授权页。请检查网络能否访问百度登录页后重试。');
      case 'Cannot create a window.':
        throw Error('Chrome 无法打开授权窗口。请在普通浏览窗口中重新打开页摘后重试。');
      default:
        throw Error('Chrome 未返回有效的百度授权结果。请重新授权，留意弹窗中的错误代码。');
    }
  }
  const data = mode==='code'?result.searchParams:new URLSearchParams(result.hash.slice(1));
  if (result.origin + result.pathname !== redirect || (data.get('state') ?? result.searchParams.get('state')) !== state) {
    throw Error('百度网盘授权校验失败：回调地址或本次请求标识不匹配，请重新授权。');
  }
  const error = data.get('error') ?? result.searchParams.get('error');
  if (error !== null) {
    switch (error) {
      case 'redirect_uri_mismatch': throw Error('百度拒绝了回调地址。请把上方完整地址复制到该应用的「安全设置 → OAuth 授权回调页地址」，保存满 1 小时后再试。');
      case 'invalid_client': throw Error('百度未识别该应用。请填写百度网盘开放平台的 AppKey，不是 AppID 或 SecretKey。');
      case 'invalid_scope': throw Error('百度未授予所需权限，请检查应用的网盘权限。');
      case 'access_denied': throw Error('百度网盘授权被拒绝，未连接。');
      default: throw Error('百度未批准本次授权，请检查应用状态与授权方式。');
    }
  }
  if(mode==='code'){
    const code=data.get('code');
    if(!code)throw Error('百度未返回授权码，请检查应用配置。');
    return {clientId,appName,code};
  }
  const token = data.get('access_token');
  const ttl = Number(data.get('expires_in'));
  if (!token || !Number.isSafeInteger(ttl) || ttl <= 0 || !data.get('scope')?.split(/[ ,]+/).includes('netdisk')) {
    throw Error('百度网盘授权校验失败：缺少有效凭证或网盘权限，请重新授权。');
  }
  return {clientId, appName, token, expiresAt:Date.now() + ttl * 1000};
}

const messages = {
  '-7':'请检查应用名称和目录权限。', '-8':'文件名冲突，请重新备份。', '-9':'未找到目标文件或目录，请核对应用名称和目录权限。',
  '-10':'网盘剩余空间不足。', 6:'请检查应用权限。', 31024:'请在控制台开通上传权限。',
  31064:'请核对应用名称与上传路径。', 31363:'分片不完整，请重新备份。', 31355:'上传任务过期，请重新备份。'
};

async function request(auth, endpoint, params, body) {
  if (Date.now() >= auth.expiresAt) throw expired();
  const query = new URLSearchParams({...params, access_token:auth.token});
  let response, data;
  try {
    response = await fetch(endpoint + '?' + query, {
      method:body ? 'POST' : 'GET', body, redirect:'error', credentials:'omit', cache:'no-store',
      referrerPolicy:'no-referrer', signal:AbortSignal.timeout(body instanceof FormData ? 90000 : 25000)
    });
    data = await response.json().catch(() => null);
  } catch { throw Error('百度网盘连接失败，请检查网络后重试。'); }
  const code = Number(data?.errno ?? data?.error_code ?? 0);
  if (response.status === 401 || [110,111,-6,31023].includes(code)) throw expired();
  if (response.status === 429 || code === 31034) throw Error('百度网盘请求过于频繁，请稍后重试。');
  if (code === -9 && params.method === 'list') throw Error('百度网盘（-9）未找到应用目录。请核对应用名称，首次使用可先上传测试文件或备份收藏。');
  if (!response.ok || !data || code !== 0) throw Error(`百度网盘（${code || response.status}）${messages[code] || '请求失败，请检查应用权限或稍后重试。'}`);
  return data;
}

export async function testBaidu(auth) {
  const result = await request(auth, fileAPI, {method:'list',dir:`/apps/${auth.appName}`,start:0,limit:1});
  if (result.errno !== 0 || !Array.isArray(result.list)) throw Error('百度网盘未返回有效的目录信息。');
}

async function uploadHost(auth, path, uploadid) {
  const result = await request(auth, pcsAPI, {method:'locateupload', appid:250528, path, uploadid, upload_version:'2.0'});
  const origin = result.servers?.find(item => /^https:\/\/[a-z0-9-]+\.pcs\.baidu\.com\/?$/i.test(item?.server))?.server;
  if (!origin) throw Error('未找到可信的百度网盘 HTTPS 上传节点。');
  return new URL(origin).origin;
}

export async function upload(auth, {name, file}) {
  const path = `/apps/${auth.appName}/${name}`;
  const hashes = [];
  const part = index => file.slice(index * partSize, (index + 1) * partSize);
  for (let i = 0; i * partSize < file.size; i++) {
    hashes.push(md5(new Uint8Array(await part(i).arrayBuffer())));
  }
  const fields = {path, size:file.size, isdir:0, rtype:1, block_list:JSON.stringify(hashes)};
  const task = await request(auth, fileAPI, {method:'precreate'}, new URLSearchParams({...fields, autoinit:1}));
  const {uploadid, block_list} = task;
  if (task.errno !== 0 || !uploadid || !Array.isArray(block_list) || block_list.length > hashes.length) throw Error('百度网盘未返回有效的上传任务。');
  const origin = await uploadHost(auth, path, uploadid);
  for (const partseq of block_list.length ? block_list : [0]) {
    if (!Number.isInteger(partseq) || !hashes[partseq]) throw Error('上传分片序号异常，已停止。');
    const body = new FormData();
    body.append('file', part(partseq), name);
    const result = await request(auth, origin + '/rest/2.0/pcs/superfile2', {
      method:'upload', type:'tmpfile', path, uploadid, partseq
    }, body);
    if (result.md5 !== hashes[partseq]) throw Error('上传分片校验失败，请重新备份。');
  }
  const result = await request(auth, fileAPI, {method:'create'}, new URLSearchParams({...fields, uploadid, mode:1}));
  if (result.errno !== 0 || !result.fs_id || result.isdir !== 0 || result.size !== file.size || !result.path?.startsWith(`/apps/${auth.appName}/`)) {
    throw Error('未能确认上传结果，请先在百度网盘检查文件。');
  }
  return result.path.split('/').at(-1);
}

export function uploadTestFile(auth) {
  const file = new Blob([crypto.getRandomValues(new Uint8Array(1024))]);
  return upload(auth, {name:`yez-test-${crypto.randomUUID()}.bin`, file});
}

// Only the API hosts receive our token. A signed PCS/CDN URL is used as issued.
const downloadAPIs = new Set(['pan.baidu.com','d.pcs.baidu.com']);
function downloadURL(value, base) {
  const invalid = () => Error(base ? '下载跳转地址无效。' : '下载地址校验失败。');
  if (typeof value !== 'string' || !value.trim()) throw invalid();
  let url;
  try { url = new URL(value, base); } catch { throw invalid(); }
  const api = downloadAPIs.has(url.hostname);
  if (url.username || url.password || url.port ||
      (!api && !/^(?:[a-z0-9-]+\.)+(?:baidupcs\.com|pcs\.baidu\.com)$/.test(url.hostname))) throw invalid();
  // Upgrade legacy links before appending credentials. Never follow an HTTP redirect.
  if (!base && api && url.protocol === 'http:') url.protocol = 'https:';
  if (url.protocol !== 'https:') throw invalid();
  return url;
}

function resolveDownload(metadata, file, dir) {
  const path=dir+'/'+file.name;
  if(metadata?.path!==path || (metadata.fs_id!=null && String(metadata.fs_id)!==String(file.fs_id)) ||
      (metadata.size!=null && Number(metadata.size)!==file.size) || Number(metadata.isdir)===1){
    throw Error('百度网盘文件信息与目录不符，请重新同步。');
  }
  try {
    return {url:downloadURL(metadata.dlink),fallback:false};
  } catch {
    // Never request a rejected link. Construct the PCS query solely from the
    // bound app directory and the sync batch selected by syncDrive.
    if(!/^\/apps\/[\p{Script=Han}a-z0-9 _-]{1,12}$/iu.test(dir) ||
       !/^yez-(?:v2|notes-v1)-[0-9a-f]{24}-[0-9a-f-]{36}\.json$/.test(file.name)){
      throw Error('下载地址校验失败，应用目录或同步文件名不符合要求。');
    }
    const url=new URL(pcsAPI);
    url.search=new URLSearchParams({method:'download',path});
    return {url,fallback:true};
  }
}

async function readBytes(response,limit){
  const reader=response.body?.getReader();
  if(!reader)throw Error('百度网盘未返回文件内容。');
  const bytes=new Uint8Array(limit);
  let length=0;
  for(;;){
    const {value,done}=await reader.read();
    if(done)return bytes.subarray(0,length);
    if(length+value.length>limit){
      await reader.cancel();
      throw Error('百度网盘文件校验失败。');
    }
    bytes.set(value,length);
    length+=value.length;
  }
}

async function downloadError(response,fallback){
  // Some nodes omit Content-Length. Read only a small error body and surface numeric codes only.
  let code;
  try{
    const data=JSON.parse(new TextDecoder().decode(await readBytes(response,4096)));
    code=Number(data?.error_code??data?.errno);
  }catch{}
  if(response.status===401 || [110,111,-6,31023].includes(code))throw expired();
  const reason=Number.isSafeInteger(code) && code ? '百度错误码 '+code : 'HTTP '+response.status;
  return Error((fallback?'百度网盘备用下载':'百度网盘下载')+'失败（'+reason+'），请检查下载权限。');
}

export function baiduDrive(auth) {
  const dir='/apps/'+auth.appName;
  return {
    async list(prefix) {
      const files=[];
      for(let start=0; ;start+=1000){
        const page=await request(auth,fileAPI,{method:'list',dir,start,limit:1000});
        if(!Array.isArray(page.list))throw Error('百度网盘目录读取失败。');
        for(const file of page.list){
          if(!file.isdir && file.server_filename?.startsWith(prefix))files.push({...file,name:file.server_filename});
        }
        if(page.list.length<1000)return files;
      }
    },
    async read(file){
      if(!Number.isSafeInteger(file.size) || !(file.size>0 && file.size<=5000000) || !/^\d+$/.test(String(file.fs_id)))throw Error('百度网盘同步文件信息无效。');
      const data=await request(auth,'https://pan.baidu.com/rest/2.0/xpan/multimedia',
        {method:'filemetas',fsids:'['+file.fs_id+']',dlink:1});
      const metadata=data.list?.[0];
      const {url,fallback}=resolveDownload(metadata,file,dir);
      if(downloadAPIs.has(url.hostname)){
        // Re-serializing the signed query via searchParams.set can change its encoding.
        if(url.searchParams.has('access_token'))url.searchParams.delete('access_token');
        url.search+=(url.search?'&':'?')+'access_token='+encodeURIComponent(auth.token);
      }
      const options={credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(30000)};
      let response;
      if(typeof window==='undefined'){
        let current=url;
        for(let hop=0;hop<5;hop++){
          response=await fetch(current,{...options,redirect:'manual',headers:{'User-Agent':'pan.baidu.com'}});
          if(response.status<300||response.status>=400)break;
          current=downloadURL(response.headers.get('location'),current);
        }
      }else{
        try { response=await fetch(url,options); }
        catch { throw Error((fallback?'百度网盘备用下载':'百度网盘下载')+'连接失败，请检查网络后重试。'); }
        if(response.redirected)downloadURL(response.url,url);
      }
      if(!response.ok)throw await downloadError(response,fallback);
      if(Number(response.headers.get('content-length'))>5000000)throw Error('百度网盘同步文件过大。');
      const buffer=await readBytes(response,file.size);
      if(buffer.byteLength!==file.size || (file.md5 && md5(buffer)!==file.md5))throw Error('百度网盘文件校验失败。');
      return JSON.parse(new TextDecoder().decode(buffer));
    },
    async write(name,data){
      const file=new Blob([JSON.stringify(data)],{type:'application/json'});
      if(await upload(auth,{file,name})!==name)throw Error('网盘返回了不同的文件名，稍后重试。');
    }
  };
}

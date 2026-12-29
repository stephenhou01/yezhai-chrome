// Only the build needs Node. Chrome launches a .NET Framework console host directly.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createPublicKey} from 'node:crypto';
import {publicKey} from '../extension/release-key.js';

const root=fileURLToPath(new URL('../',import.meta.url));
export function buildWindows(directory,spki=publicKey){
  if(process.platform!=='win32')throw Error('请在 Windows 上构建更新助手。');
  const framework=path.join(process.env.SystemRoot,'Microsoft.NET');
  const csc=['Framework64','Framework'].map(dir=>path.join(framework,dir,'v4.0.30319','csc.exe')).find(p=>fs.existsSync(p));
  if(!csc)throw Error('请安装 .NET Framework 4.8。');
  const key=createPublicKey({key:Buffer.from(spki,'base64'),type:'spki',format:'der'}).export({format:'jwk'});
  if(key.crv!=='P-256')throw Error('发布公钥必须为 P-256。');
  // BCRYPT_ECCPUBLIC_BLOB: ECDSA P-256 magic, coordinate size, X, Y.
  const blob=Buffer.concat([Buffer.from('4543533120000000','hex'),Buffer.from(key.x,'base64url'),Buffer.from(key.y,'base64url')]);
  fs.mkdirSync(directory,{recursive:true});
  const pin=path.join(directory,'ReleaseKey.cs');
  fs.writeFileSync(pin,'static class ReleaseKey { public const string Blob = "'+blob.toString('base64')+'"; }\n');
  const binary=path.join(directory,'yezhai-update.exe');
  execFileSync(csc,['/nologo','/optimize+','/warnaserror','/codepage:65001','/target:exe',
    '/reference:System.Web.Extensions.dll','/out:'+binary,path.join(root,'updater','WindowsHost.cs'),pin],
    {windowsHide:true,stdio:'inherit'});
  return binary;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  console.log(buildWindows(path.join(root,'.build','windows')));

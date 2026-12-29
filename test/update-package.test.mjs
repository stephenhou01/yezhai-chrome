import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {checkUpdatePackage} from '../scripts/check-update-compat.mjs';
import {valid} from '../web/lib/releases.mjs';
import {createPublicKey,generateKeyPairSync,createHash,sign} from 'node:crypto';
import {extensionId,rank} from '../extension/release.js';
import {publicKey} from '../extension/release-key.js';

test('current release source passes the Windows package guard; regressions block publication',()=>{
  const root=new URL('../extension/',import.meta.url);
  const entries=fs.readdirSync(root).sort().filter(name=>name==='manifest.json'||/^[\w-]{1,64}\.(js|html|css|png)$/.test(name));
  const files=Object.fromEntries(entries.map(name=>[name,fs.readFileSync(new URL(name,root)).toString('base64')]));
  const check=(changes={})=>checkUpdatePackage(JSON.stringify({...files,...changes}));
  check();
  assert.throws(()=>check({'installer.js':undefined}),/installer/);
  assert.throws(()=>check({'updater.js':'invalid'}),/updater/);
  assert.throws(()=>check({'UPDATER.js':''}),/大小写/);
  const reserved=Object.fromEntries(Object.entries({...files,'NUL.js':''}).sort(([a],[b])=>a<b?-1:1));
  assert.throws(()=>checkUpdatePackage(JSON.stringify(reserved)),/Windows 不支持/);
  const manifest=JSON.parse(Buffer.from(files['manifest.json'],'base64'));
  manifest.permissions=manifest.permissions.filter(name=>name!=='nativeMessaging');
  assert.throws(()=>check({'manifest.json':Buffer.from(JSON.stringify(manifest)).toString('base64')}),/权限/);
  assert(rank(manifest.version)>0);
  const pin=createPublicKey({key:Buffer.from(publicKey,'base64'),type:'spki',format:'der'}).export({format:'jwk'});
  const point=Buffer.concat([Buffer.from([4]),Buffer.from(pin.x,'base64url'),Buffer.from(pin.y,'base64url')]);
  assert(fs.readFileSync(new URL('../updater/ReleaseKey.swift',import.meta.url),'utf8').includes(point.toString('base64')));
});

test('protocol 1 release service accepts the signed Windows capability and rejects header edits',()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const digest=value=>createHash('sha256').update(value).digest('hex');
  const files='{}',zip=Buffer.from('zip');
  const header=JSON.stringify({id:extensionId,version:'3.1.4',protocol:1,windowsUpdater:1,notes:'',digest:digest(files),zipDigest:digest(zip)});
  const signature=sign('sha256',Buffer.from(header),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
  const signed={header,signature,files,zip:zip.toString('base64')};
  assert(valid(signed,publicKey));
  assert(!valid({...signed,header:header.replace('"windowsUpdater":1','"windowsUpdater":0')},publicKey));
});

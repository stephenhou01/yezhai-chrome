// Each fixture has a throwaway signing key and its own copy of the client and builder.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {extensionId} from '../extension/release.js';

export function fixture(t){
  const tmp=fs.realpathSync.native(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(tmp,'yezhai-test-'));
  t.after(()=>{
    if(path.dirname(dir)!==tmp||!path.basename(dir).startsWith('yezhai-test-'))throw Error('unexpected test directory');
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  const root=fileURLToPath(new URL('../',import.meta.url));
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const spki=publicKey.export({type:'spki',format:'der'}).toString('base64');
  const ext=path.join(dir,'extension');
  fs.mkdirSync(ext);
  fs.writeFileSync(path.join(dir,'package.json'),'{"type":"module"}');
  for(const name of ['release.js','routes.js','installer.js','updater.js','upgrade-ui.js','manifest.json'])
    fs.copyFileSync(path.join(root,'extension',name),path.join(ext,name));
  fs.writeFileSync(path.join(ext,'release-key.js'),'export const channel="test", publicKey="'+spki+'";');
  const load=name=>import(pathToFileURL(path.join(dir,name)));
  const manifest=JSON.parse(fs.readFileSync(path.join(ext,'manifest.json')));
  const sha=data=>createHash('sha256').update(data).digest('hex');
  function release(version,changes={},metadata={},full=false){
    const data={};
    for(const name of fs.readdirSync(ext))data[name]=fs.readFileSync(path.join(ext,name));
    Object.assign(data,{'manifest.json':JSON.stringify({...manifest,version}),'worker.js':"import './updater.js';",
      'panel.html':'<title>页摘</title>','panel.js':'// example','icon16.png':Buffer.from([251,255,255])},changes);
    if(full)for(const name of fs.readdirSync(path.join(root,'extension'))){
      if(/^[\w-]+\.(js|png|css|html)$/.test(name)&&name!=='release-key.js')
        data[name]=fs.readFileSync(path.join(root,'extension',name));
    }
    const files=JSON.stringify(Object.fromEntries(Object.keys(data).sort().map(name=>[name,Buffer.from(data[name]).toString('base64')])));
    const zip=Buffer.from('test zip');
    const header=JSON.stringify({id:extensionId,protocol:1,windowsUpdater:1,version,notes:'测试',digest:sha(files),zipDigest:sha(zip),...metadata});
    const signature=sign('sha256',Buffer.from(header),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
    return {header,signature,files,zip:zip.toString('base64')};
  }
  return {dir,root,load,release,manifest};
}

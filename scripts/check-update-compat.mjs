import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const modules=['installer.js','updater.js','upgrade-ui.js','release-key.js','release.js','routes.js','worker.js','panel.html'];
export function checkUpdatePackage(body){
  const files=JSON.parse(body),names=Object.keys(files);
  if(names.length>120||new Set(names.map(n=>n.toLowerCase())).size!==names.length||
     body!==JSON.stringify(files,[...names].sort()))throw Error('更新包顺序、数量或文件名大小写不兼容。');
  for(const name of names){
    if(name!=='manifest.json'&&(!/^[\w-]{1,64}\.(js|html|css|png)$/.test(name)||/^(con|prn|aux|nul|com\d|lpt\d)\./i.test(name)))
      throw Error('Windows 不支持此文件名 '+name);
  }
  // A prebuilt release must use the same updater that the contract tests exercise.
  for(const name of modules){
    if(files[name]!==fs.readFileSync(path.join(root,'extension',name)).toString('base64'))
      throw Error('请用签名包对应的源码验证更新模块 '+name);
  }
  const read=name=>Buffer.from(files[name],'base64').toString();
  const manifest=JSON.parse(read('manifest.json'));
  if(!files['panel.js']||!manifest.permissions.includes('nativeMessaging')||
     manifest.background.service_worker!=='worker.js'||manifest.side_panel.default_path!=='panel.html'||
     !/import\s*['"]\.\/updater\.js['"]/.test(read('worker.js'))||!read('panel.html').includes('src="upgrade-ui.js"'))
    throw Error('缺少更新权限或入口。');
  for(const id of ['upgradeNow','upgradeSteps','probeAgain','windowsHelp','checkVersion','updateSchedule']){
    if(!read('panel.html').includes('id="'+id+'"'))throw Error('缺少更新控件 '+id);
  }
}
export function requireUpdateCompatibility(body){
  checkUpdatePackage(body);
  execFileSync(process.execPath,['--test','test/update-installer.test.mjs'],{cwd:root,stdio:'inherit'});
}

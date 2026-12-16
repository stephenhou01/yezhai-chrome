// Use the same fixed endpoints and parsers on the server and in local-only mode.
import {copyFileSync,existsSync,mkdirSync} from 'node:fs';
const dest=new URL('./lib/shared/',import.meta.url);
mkdirSync(dest,{recursive:true});
for(const file of ['ai.js','usage.js','note-data.js','baidu.js','dropbox.js','md5.js','vault.js']){
  const source=new URL('../extension/'+file,import.meta.url);
  const output=new URL(file,dest);
  if(existsSync(source))copyFileSync(source,output);
  else if(!existsSync(output))throw Error('Missing provider module '+file);
}

import {chromium} from 'playwright';
import {resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';

const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const scope=createHash('sha256').update('guest').digest('hex').slice(0,24);
const files=[
  ['yez-v2','yezhai-sync-v2',{id:randomUUID(),time:1,question:'测试',answer:'网盘收藏'}],
  ['yez-notes-v1','yezhai-notes-v1',{id:randomUUID(),stamp:Date.now()+'-'+randomUUID(),title:'测试',text:'网盘便签',pinned:false}],
  ['yez-v2','yezhai-sync-v2',{id:randomUUID(),time:2,question:'测试',answer:'备用收藏'}],
  ['yez-notes-v1','yezhai-notes-v1',{id:randomUUID(),stamp:Date.now()+'-'+randomUUID(),title:'备用',text:'备用便签',pinned:false}]
].map(([prefix,format,item],i)=>{
  const name=[prefix,scope,randomUUID()].join('-')+'.json';
  const body=Buffer.from(JSON.stringify({scope,format,items:[item]}));
  const meta={fs_id:i+1,server_filename:name,path:'/apps/demo/'+name,size:body.length,md5:createHash('md5').update(body).digest('hex')};
  return {meta,body};
});
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
try{
  const downloads=[],unexpected=[];
  await ctx.route(/^https?:/,async route=>{
    const url=new URL(route.request().url()),q=url.searchParams;
    if(url.pathname==='/api/updates')return route.fulfill({json:{empty:true}});
    if(url.hostname==='pan.baidu.com' && q.get('method')==='list')
      return route.fulfill({json:{errno:0,list:files.map(f=>f.meta)}});
    if(url.hostname==='pan.baidu.com' && q.get('method')==='filemetas'){
      const [id]=JSON.parse(q.get('fsids'));
      const dlink=['https://d.pcs.baidu.com/file/1?sign=test','https://bj01.baidupcs.com/file/2?sign=test',
        'https://unknown.invalid/file/3',null][id-1];
      return route.fulfill({json:{errno:0,list:[{...files[id-1].meta,dlink}]}});
    }
    if(url.origin+url.pathname==='https://d.pcs.baidu.com/rest/2.0/pcs/file' && q.get('method')==='download'){
      const file=files.find(f=>f.meta.path===q.get('path'));
      downloads.push(['path-'+file.meta.fs_id,q.get('access_token')]);
      return route.fulfill({body:file.body,contentType:'application/json'});
    }
    if(['d.pcs.baidu.com','bj01.baidupcs.com'].includes(url.hostname)){
      downloads.push([url.hostname,q.get('access_token')]);
      return route.fulfill({body:files[Number(url.pathname.split('/').pop())-1].body,contentType:'application/json'});
    }
    unexpected.push(url.hostname);
    return route.abort();
  });
  const p=await ctx.newPage();
  p.setDefaultTimeout(6000);
  await p.goto('chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html');
  await p.waitForSelector('#accountButton[title*="游客"]');
  await p.evaluate(async()=>{
    const {store}=await import('./account.js');
    const binding=crypto.randomUUID();
    await store.write('baidu',{binding,token:'mock',appName:'demo',clientId:'mockkey',sync:true,expiresAt:Date.now()+60000});
    await store.put('grant-baidu',binding);
  });
  for(let i=0;i<2;i++){
    await p.reload();
    await p.click('#accountButton');
    if(i)await p.click('#syncAll');
    await p.locator('#baiduReport').getByText(/已同步/).waitFor();
    assert.deepEqual(await p.evaluate(async()=>{
      const {store}=await import('./account.js');
      const {notes}=await import('./destinations.js');
      return [(await store.rows()).map(c=>c.answer).sort(),(await notes.rows()).map(n=>n.text).sort()];
    }),[['备用收藏','网盘收藏'],['备用便签','网盘便签']]);
    assert.deepEqual(downloads,[['d.pcs.baidu.com','mock'],['path-3','mock'],['bj01.baidupcs.com',null],['path-4','mock']]);
    assert.deepEqual(unexpected,[]);
  }
  console.log('Baidu local sync restored clips and notes via both direct and fallback downloads without duplication.');
}finally{await ctx.close()}

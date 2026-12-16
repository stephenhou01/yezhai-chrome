import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
const errors=[];
try{
  const p=await ctx.newPage();
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(4800);
  await ctx.route(/^https?:/,route=>route.abort());
  await p.setViewportSize({width:470,height:760});
  await p.goto('chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html');
  await p.click('[data-view=library]');
  const topic='小程序类目';
  const prompt='请用通俗的语言解释选中的概念，并使用生活的举例加上高中生能理解的内容解释';
  const body='小程序类目就像商店门口的招牌，告诉用户这里提供哪些服务。比如经营咖啡店可以选餐饮，在线卖书则可以选图书零售。选对类目后，再按实际业务补充资料。';
  const url='https://mp.weixin.qq.com/document/guide?section=category#intro';
  const title='小程序发布前的准备工作 - 微信公众平台';
  const records=[
    {time:Date.now(),question:prompt,quote:topic,answer:body,title,url,model:'OpenAI · gpt-6.2-sol'},
    {time:Date.now()-10000,question:'视频',quote:'视频：40 秒高清，肝了 3 天 3 夜，消耗了 20 亿 Token，用我 1 万块的 Mac Mini 和 ChatGPT 复原了圆明园十二铜首喷泉。',answer:'',title:'消息中心 - 哔哩哔哩弹幕视频网 - bilibili',url:'https://message.bilibili.com/',model:'网页摘录'},
    {time:Date.now()-86400000,question:'请用简短的中文逐条提炼所选内容的要点。',quote:'网站发布流程',answer:'发布前，先检查服务类目，准备业务材料，并核对提交审核的版本。'+'技术资料。'.repeat(210)+'前置上下文 C++[A].* 后置上下文 <img src=x>。',url:'https://developers.weixin.qq.com/guide/publish',title:'上线前的检查清单',model:'OpenAI · gpt-6.2-sol'},
    {time:Date.now()-90000000,question:'这个地震强度大吗',answer:'震级描述地震释放的能量，烈度描述某个地区感受到的震动程度。',model:'OpenAI · gpt-6.2-sol'}
  ];
  await p.evaluate(async items=>{
    const {store}=await import('./account.js');
    await store.merge(items.map(item=>({...item,id:crypto.randomUUID()})));
    await (await import('./library.js')).reloadClips();
  },records);
  const rows=p.locator('#results details');
  await p.waitForSelector('#results .clipIndicator[data-state=local]');
  assert.equal(await rows.count(),4);
  assert.equal(await rows.first().locator('.clipHeading').textContent(),'微信公众号 · 解释「小程序类目」');
  assert.equal(await p.locator('.clipSize.over').count(),1);
  assert.equal(await p.locator('.excerptPreview').count(),4);
  assert(await p.locator('.excerptPreview').evaluateAll(nodes=>nodes.every(n=>n.clientHeight<=2*parseFloat(getComputedStyle(n).lineHeight)+1)));
  await p.screenshot({path:'../.build/search-list.png'});
  await p.fill('#search','类目');
  assert.equal(await rows.count(),2);
  await rows.first().locator('summary').click();
  await p.waitForSelector('.clipSource');
  assert.equal(await rows.first().locator('.clipQuestion').textContent(),prompt);
  assert.equal(await rows.first().locator('.answer').textContent(),body);
  assert.equal(await rows.first().locator('blockquote mark').textContent(),'类目');
  assert.deepEqual(await rows.first().locator('dd').allTextContents(),[title,url]);
  assert.equal(await rows.first().locator('dd a').count(),0);
  await p.screenshot({path:'../.build/search-hit.png'});
  await p.fill('#search','section=category');
  assert.equal(await p.locator('dd mark').textContent(),'section=category');
  await p.fill('#search','发布前的准备');
  assert.equal(await p.locator('dd mark').textContent(),'发布前的准备');
  await p.fill('#search','举例');
  assert.equal(await p.locator('.clipQuestion mark').textContent(),'举例');
  await p.fill('#search','c++[a].*');
  await p.setViewportSize({width:320,height:640});
  assert.equal(await rows.count(),1);
  assert.equal(await p.locator('.excerptPreview mark').textContent(),'C++[A].*');
  assert((await p.locator('.excerptPreview').textContent()).includes('前置上下文 C++[A].* 后置上下文'));
  assert(await p.locator('.excerptPreview').evaluate(n=>n.querySelector('mark').getBoundingClientRect().bottom<=n.getBoundingClientRect().bottom+1));
  await rows.first().locator('summary').click();
  await p.waitForSelector('.answer mark');
  assert.equal(await p.locator('#results .answer').textContent(),records[2].answer);
  assert.equal(await p.locator('#results img').count(),0);
  assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await p.fill('#search','没有这个词');
  assert.equal(await rows.count(),0);
  await p.fill('#search','');
  assert.equal(await rows.count(),4);
  assert.equal(await p.locator('#results mark').count(),0);
  const web=await ctx.newPage();
  await web.route('https://reading.example.test/**',r=>r.fulfill({contentType:'text/html; charset=utf-8',
    body:'<title>长文收藏测试</title><p style="font-size:14px">'+'选'.repeat(1001)+'</p>'}));
  await web.setViewportSize({width:800,height:650});
  await web.goto('https://reading.example.test/article');
  await web.locator('p').click({clickCount:3});
  const popup=web.locator('html > div');
  await popup.waitFor();
  const box=await popup.boundingBox();
  assert(box.width>290);
  await web.screenshot({path:'../.build/search-warning.png'});
  await web.mouse.click(box.x+box.width-26,box.y+18);
  await p.waitForFunction(()=>document.querySelector('#results details .clipSize')?.textContent==='1001 字 · 超过 1000 字');
  await rows.first().locator('summary').click();
  assert.equal(await rows.first().locator('blockquote').textContent(),'选'.repeat(1001));
  assert.deepEqual(errors,[]);
  console.log('Headings, previews, count, narrow context, literal search, plain source and highlighting passed');
}finally{await ctx.close()}

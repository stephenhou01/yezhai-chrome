import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clipHeading,clipSize,countText,searchPattern,preview} from '../extension/clip-text.js';

const item={url:'https://mp.weixin.qq.com/post',title:'产品发布 · 开发文档',quote:'小程序类目',question:'请用通俗的语言解释选中的概念，并使用生活的举例加上高中生能理解的内容解释',answer:'用来说明小程序提供的服务。'};
test('favorite headings prefer the source, operation and selected term to long instructions',()=>{
  assert.equal(clipHeading(item),'微信公众号 · 解释「小程序类目」');
  assert.equal(clipHeading({...item,question:'请把下面的选文翻译为英文'}),'微信公众号 · 翻译「小程序类目」');
  assert.equal(clipHeading({...item,question:'请提炼要点'}),'微信公众号 · 摘要「小程序类目」');
  assert.equal(clipHeading({...item,answer:'',url:'https://message.bilibili.com/'}),'哔哩哔哩 · 摘录「小程序类目」');
  assert.equal(clipHeading({question:'这个地震强度大吗',answer:'答复'}),'这个地震强度大吗');
  assert.match(clipHeading({...item,url:'https://fakebilibili.com'}),/^fakebilibili.com/);
});
test('count the saved selection and answer only, warn after 1000 visible characters',()=>{
  assert.equal(countText(' A\n\t日👩‍💻e\u0301 🇨🇳'),5);
  const full={...item,answer:'字'.repeat(995)};
  assert.deepEqual(clipSize(full),{count:1000,over:false,label:'1000 字'});
  assert.equal(clipSize({...full,answer:full.answer+'🥥'}).over,true);
  assert.equal(clipSize({...item,answer:'',quote:'字'.repeat(1001)}).count,1001);
});
test('literal matching returns context around late hits, including special characters and mixed case',()=>{
  const article={...item,answer:'长'.repeat(9000)+'河流 C++[a].* 长城'+'尾'.repeat(300)};
  const result=preview(article,'',searchPattern(' c++[A].* '));
  assert.equal(result.label,'回答');
  assert(result.text.includes('河流 C++[a].* 长城'));
  assert(result.text.length<200);
  assert.equal(preview(article,'',searchPattern('post')).label,'网址');
  assert.equal(preview(article,'',searchPattern('研发')),null);
});

// Display-only metadata. Never shorten the saved text or send it to a model.
const sites={
  'mp.weixin.qq.com':'微信公众号','developers.weixin.qq.com':'微信开放文档','weixin.qq.com':'微信',
  'bilibili.com':'哔哩哔哩','zhihu.com':'知乎','baike.baidu.com':'百度百科','baidu.com':'百度',
  'xiaohongshu.com':'小红书','douyin.com':'抖音','weibo.com':'微博','wikipedia.org':'维基百科',
  'youtube.com':'YouTube','github.com':'GitHub','chatgpt.com':'ChatGPT'
};
function website(url){
  if(!url)return '';
  try{
    const host=new URL(url).hostname.replace(/^www\./,'');
    const domain=Object.keys(sites).find(name=>host===name||host.endsWith('.'+name));
    return sites[domain]||host;
  }catch{return ''}
}
const compact=s=>s.replace(/\s+/gu,' ').trim();
function short(s,max){
  const chars=Array.from(compact(s.slice(0,500)));
  return chars.length>max?chars.slice(0,max).join('').trimEnd()+'…':chars.join('');
}
function actionFor(prompt){
  const intent=prompt.match(/翻译|译成|译为|解释|释义|解读|说明含义|概括|总结|摘要|提炼|归纳|润色|改写|translate|explain|summari[sz]e/i)?.[0];
  if(!intent)return '';
  if(/译|translate/i.test(intent))return '翻译';
  if(/解释|释义|解读|说明含义|explain/i.test(intent))return '解释';
  if(/润色|改写/.test(intent))return intent;
  return '摘要';
}
export function clipHeading(item){
  const site=website(item.url);
  const page=short(item.title||'',28);
  const quote=item.quote||'';
  const phrase=quote.split(/[，。！？；\n]/u,1)[0].trim();
  const term=!item.answer && phrase.length>=4?short(phrase,16):short(quote,18);
  const question=short(item.question,38);
  const action=item.answer?actionFor(item.question):'摘录';
  const subject=term||(page!==site?page:'');
  let title=question;
  if(subject && action)title=action+'「'+subject+'」';
  else if(term)title='「'+term+'」'+question;
  return [site,title||page||'网页摘录'].filter(Boolean).join(' · ');
}

const segmenter=new Intl.Segmenter('zh',{granularity:'grapheme'});
export function countText(text){
  if(!text)return 0;
  if(!/[\p{M}\u200d\u{10000}-\u{10FFFF}]/u.test(text))return text.replace(/\s/g,'').length;
  let count=0;
  for(const {segment} of segmenter.segment(text))if(!/^\s+$/u.test(segment))count++;
  return count;
}
export function clipSize(item){
  const count=countText(item.quote)+countText(item.answer);
  return {count,over:count>1000,label:count+' 字'+(count>1000?' · 超过 1000 字':'')};
}
export function searchPattern(value){
  const query=value.trim();
  return query?new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'iu'):null;
}
export function preview(item,heading,pattern){
  const fields=[['回答',item.answer],['选文',item.quote],['提问',item.question],
    ['网页标题',item.title],['网址',item.url],['来源',item.model],['标题',heading]];
  if(!pattern){
    const body=item.answer||item.quote||item.question;
    return {text:compact(body.slice(0,500)).replace(/\*\*|^#{1,6} /g,'').slice(0,200)};
  }
  for(const [label,value] of fields){
    if(!value)continue;
    const match=pattern.exec(value);
    if(!match)continue;
    // Start close enough to keep a late hit visible even in a narrow side panel.
    const prefix=value.slice(Math.max(0,match.index-200),match.index);
    const before=Array.from(compact(prefix));
    const after=compact(value.slice(match.index+match[0].length,match.index+match[0].length+350));
    const left=before.slice(-10).join('');
    const leading=/\s$/.test(prefix)?' ':'';
    const trailing=/^\s/.test(value.slice(match.index+match[0].length))?' ':'';
    return {label,late:match.index>80,text:(before.length>10||match.index>200?'…':'')+left+leading+match[0]+trailing+after.slice(0,160)};
  }
  return null;
}

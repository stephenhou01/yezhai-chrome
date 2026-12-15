export const initial={send:false,items:[
  {id:'translate',name:'翻译',prompt:'请把选中的内容翻译为英文，保留原文的语气和格式。',key:'1'},
  {id:'explain',name:'解释下',prompt:'请用通俗的语言解释选中的概念，并举一个具体例子。',key:'2'},
  {id:'summary',name:'提炼要点',prompt:'请用简短的中文逐条提炼所选内容的要点。',key:'3'}
]};
export async function commands(){
  return (await chrome.storage.local.get('quickCommands')).quickCommands||initial;
}
export function validateCommands(items){
  if(items.length>12)throw Error('最多设置 12 条指令。');
  const keys=new Set(),names=new Set();
  for(const {name,prompt,key} of items){
    if(!name||!prompt||name.length>16||prompt.length>3000)throw Error('请填写指令名称和提示词。');
    if(names.has(name))throw Error('请给每条指令使用不同的名称。');
    if(key&&(!/^[1-9]$/.test(key)||keys.has(key)))throw Error('快捷键重复，请换一个数字。');
    names.add(name);
    if(key)keys.add(key);
  }
}

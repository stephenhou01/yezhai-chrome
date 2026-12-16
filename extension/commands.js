export const initial={send:false,items:[
  {id:'translate',name:'翻译',prompt:'请把选中的内容翻译为英文，保留原文的语气和格式。',key:'1'},
  {id:'explain',name:'解释概念',prompt:'请用通俗的语言解释选中的概念，并举一个具体例子。',key:'2'},
  {id:'summary',name:'摘要',prompt:'请用简短的中文逐条提炼所选内容的要点。',key:'3'}
]};
export async function commands(){
  const {quickCommands}=await chrome.storage.local.get('quickCommands');
  if(!quickCommands)return initial;
  // Rename only the previous built-in labels. Keep user prompts, bindings and order.
  const legacy={explain:'解释下',summary:'提炼要点'};
  const items=quickCommands.items.map(item=>{
    const preset=initial.items.find(c=>c.id===item.id);
    if(!preset||item.name!==legacy[item.id]||quickCommands.items.some(c=>c.name===preset.name))return item;
    return {...item,name:preset.name};
  });
  return {...quickCommands,items};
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

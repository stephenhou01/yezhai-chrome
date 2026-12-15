import {$,element,action,toast,handle} from './ui.js';
import {commands,validateCommands} from './commands.js';

export async function setupCommands(use){
  const container=$('commandRows');
  function add(item){
    const row=element('div',null,'commandRow'),line=element('div',null,'row');
    row.dataset.id=item.id||crypto.randomUUID();
    const name=element('input'),key=element('select'),prompt=element('textarea');
    name.maxLength=16;name.value=item.name||'';name.placeholder='指令名称';
    name.setAttribute('aria-label','指令名称');
    key.setAttribute('aria-label','网页快捷键');
    key.append(new Option('无快捷键',''));
    for(let i=1;i<=9;i++)key.append(new Option('Alt / ⌥ + '+i,String(i)));
    key.value=item.key||'';
    prompt.rows=3;prompt.maxLength=3000;prompt.placeholder='输入提示词，选中文字会自动作为引用附上';
    prompt.setAttribute('aria-label','提示词');
    prompt.value=item.prompt||'';
    const remove=action('','trash',()=>row.remove());
    remove.title='删除指令';remove.setAttribute('aria-label','删除指令');
    line.append(name,key,remove);row.append(line,prompt);container.append(row);
    return name;
  }
  function draw(data){
    container.replaceChildren();
    $('quickSend').checked=data.send;
    $('suggestions').replaceChildren();
    for(const item of data.items){
      add(item);
      const button=action(item.name,null,()=>use(item.id));
      button.title=item.prompt;
      $('suggestions').append(button);
    }
  }
  draw(await commands());
  $('addCommand').onclick=()=>{
    if(container.childElementCount>=12)return toast('最多设置 12 条指令');
    add({}).focus();
  };
  $('saveCommands').onclick=async()=>{
    const items=Array.from(container.children,row=>({id:row.dataset.id,name:row.querySelector('input').value.trim(),
      key:row.querySelector('select').value,prompt:row.querySelector('textarea').value.trim()}));
    try{
      validateCommands(items);
      await chrome.storage.local.set({quickCommands:{items,send:$('quickSend').checked}});
      toast('划词指令已保存');
    }catch(e){handle(e)}
  };
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&changes.quickCommands)draw(changes.quickCommands.newValue);
  });
}

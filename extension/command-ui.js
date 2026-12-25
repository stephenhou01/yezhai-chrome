import {$,element,action,toast,handle} from './ui.js';
import {commands,validateCommands} from './commands.js';

function setupSelection(){
  const enabled=$('selectionEnabled'),min=$('selectionMin'),words=$('selectionWords'),block=$('selectionBlock');
  const local=chrome.storage.local;
  let siteKey,revision=0,expiry;
  async function refresh(){
    const seq=++revision;
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    const hostname=tab&&await chrome.tabs.sendMessage(tab.id,{type:'selectionHost'},{frameId:0}).catch(()=>null);
    const key=hostname?'selectionBlock:'+hostname:null;
    const data=await local.get(['selectionEnabled','selectionMin','selectionWords',...(key?[key]:[])]);
    if(seq!==revision)return;
    enabled.checked=data.selectionEnabled!==false;
    if(document.activeElement!==min)min.value=data.selectionMin||1;
    if(document.activeElement!==words)words.value=data.selectionWords||'';
    siteKey=key;
    $('selectionHost').textContent=hostname||'请打开或刷新普通网页';
    block.disabled=!key;
    const until=data[key];
    clearTimeout(expiry);
    block.value=until==='always'?'always':until>Date.now()?'pause':'allow';
    block.options[1].textContent=block.value==='pause'?'屏蔽至 '+new Date(until).toLocaleTimeString():'屏蔽 1 小时';
    if(block.value==='pause')expiry=setTimeout(refresh,until-Date.now()+50);
  }
  enabled.onchange=()=>local.set({selectionEnabled:enabled.checked}).catch(handle);
  min.onchange=()=>{
    min.value=Math.max(1,Math.min(16000,Math.floor(Number(min.value)||1)));
    local.set({selectionMin:Number(min.value)}).catch(handle);
  };
  words.oninput=()=>local.set({selectionWords:words.value}).catch(handle);
  block.onchange=()=>{
    if(!siteKey)return;
    const write=block.value==='allow'?local.remove(siteKey):
      local.set({[siteKey]:block.value==='always'?'always':Date.now()+3600000});
    write.catch(handle).finally(refresh);
  };
  $('commandsTab').addEventListener('click',refresh);
  chrome.tabs.onActivated.addListener(refresh);
  chrome.tabs.onUpdated.addListener((id,change,tab)=>{
    if(tab.active&&change.status)refresh();
  });
  local.onChanged.addListener(changes=>{
    if(Object.keys(changes).some(k=>k.startsWith('selection')))refresh();
  });
  refresh();
}

export async function setupCommands(use){
  setupSelection();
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

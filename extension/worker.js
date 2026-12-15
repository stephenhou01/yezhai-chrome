import './updater.js';
import {commands} from './commands.js';

let pending=Promise.resolve();
function refreshMenus(){
  pending=pending.catch(()=>{}).then(async()=>{
    const {items}=await commands();
    await new Promise(resolve=>chrome.contextMenus.removeAll(resolve));
    const menu=(id,title)=>chrome.contextMenus.create({id,title,contexts:['selection'],documentUrlPatterns:['http://*/*','https://*/*']});
    menu('quote','用页摘提问');
    for(const item of items)menu('quick:'+item.id,item.name);
  });
}
chrome.runtime.onInstalled.addListener(refreshMenus);
chrome.runtime.onStartup.addListener(refreshMenus);
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes.quickCommands)refreshMenus();
});
function showPanel(tab,text,commandId) {
  chrome.sidePanel.open({windowId:tab.windowId}).catch(()=>{});
  if(!/^https?:/.test(tab.url))return;
  if(text)chrome.storage.session.set({['quote:'+tab.windowId]:{
    type:'quote',text:text.slice(0,16000),title:tab.title,url:tab.url,time:Date.now(),commandId
  }});
  chrome.scripting.executeScript({target:{tabId:tab.id},files:['selection.js']}).catch(()=>{});
}
chrome.action.onClicked.addListener(tab=>showPanel(tab));
chrome.contextMenus.onClicked.addListener((info,tab)=>{
  const id=String(info.menuItemId);
  if(id==='quote'||id.startsWith('quick:'))showPanel(tab,info.selectionText,id.slice(6));
});
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(!sender.tab||sender.frameId!==0||sender.id!==chrome.runtime.id)return;
  if(msg?.type==='actions'){
    commands().then(({items})=>reply(items.map(({id,name,key})=>({id,name,key}))));
    return true;
  }
  if(msg?.type==='quote'&&typeof msg.text==='string')showPanel(sender.tab,msg.text,msg.commandId);
});

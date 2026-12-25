import './updater.js';
import {saveExcerpt} from './excerpt.js';
import {commands} from './commands.js';

let pending=Promise.resolve();
function refreshMenus(){
  pending=pending.catch(()=>{}).then(async()=>{
    const {items}=await commands();
    await new Promise(resolve=>chrome.contextMenus.removeAll(resolve));
    const menu=(id,title)=>chrome.contextMenus.create({id,title,contexts:['selection'],documentUrlPatterns:['http://*/*','https://*/*']});
    menu('bookmark','收藏选文到页摘');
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
  // The manifest handles new pages. The toolbar also covers tabs open before upgrade.
  if(!text)chrome.scripting.executeScript({target:{tabId:tab.id},files:['selection.js']}).catch(()=>{});
}
const failed={error:'收藏失败，请检查本机存储后重试'};
async function saveFromMenu(info,tab){
  const result=await saveExcerpt(info.selectionText,{url:info.pageUrl||tab.url,title:tab.title}).catch(()=>failed);
  const message=result.error||((result.duplicate?'已收藏过':'已收藏选文和网址')+' · '+result.size.label);
  try{
    await chrome.scripting.executeScript({
      target:{tabId:tab.id},args:[message],
      func:text=>{
        const host=document.createElement('div');
        host.style.cssText='all:initial!important;position:fixed!important;bottom:28px!important;left:50%!important;transform:translateX(-50%)!important;z-index:2147483647!important;pointer-events:none!important';
        const note=document.createElement('div');
        note.setAttribute('role','status');
        note.style.cssText='padding:9px 14px;border-radius:10px;color:white;background:#153935;font:13px/1.6 system-ui;white-space:nowrap';
        note.textContent=text;
        host.attachShadow({mode:'closed'}).append(note);
        document.documentElement.append(host);
        setTimeout(()=>host.remove(),2400);
      }
    });
  }catch{
    await chrome.notifications.create({type:'basic',iconUrl:'icon128.png',title:'页摘',message});
  }
}
chrome.action.onClicked.addListener(tab=>showPanel(tab));
chrome.contextMenus.onClicked.addListener((info,tab)=>{
  const id=String(info.menuItemId);
  if(id==='bookmark')return saveFromMenu(info,tab);
  if(id==='quote'||id.startsWith('quick:'))showPanel(tab,info.selectionText,id.slice(6));
});
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(!sender.tab||sender.frameId!==0||sender.id!==chrome.runtime.id)return;
  const tab={windowId:sender.tab.windowId,id:sender.tab.id,url:sender.url||sender.tab.url,
    title:sender.tab.title||(typeof msg?.title==='string'?msg.title:'')};
  if(msg?.type==='bookmark'&&typeof msg.text==='string'){
    saveExcerpt(msg.text,tab).then(reply,()=>reply(failed));
    return true;
  }
  if(msg?.type==='viewBookmark'&&typeof msg.id==='string'&&/^https?:/.test(sender.url)){
    const {windowId}=sender.tab;
    chrome.sidePanel.open({windowId}).catch(()=>{});
    chrome.storage.session.set({['quote:'+windowId]:{type:'bookmark',id:msg.id,time:Date.now()}});
    return;
  }
  if(msg?.type==='selectionSettings'){
    const {windowId}=sender.tab;
    chrome.sidePanel.open({windowId}).catch(()=>{});
    chrome.storage.session.set({['quote:'+windowId]:{type:'selectionSettings',time:Date.now()}});
    return;
  }
  if(msg?.type==='actions'){
    commands().then(({items})=>reply(items.map(({id,name,key})=>({id,name,key}))));
    return true;
  }
  if(msg?.type==='quote'&&typeof msg.text==='string')showPanel(tab,msg.text,msg.commandId);
});

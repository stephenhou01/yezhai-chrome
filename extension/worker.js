chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'quote', title: '用页摘提问', contexts: ['selection'], documentUrlPatterns: ['http://*/*', 'https://*/*'] });
});

function showPanel(tab, text) {
  chrome.sidePanel.open({ windowId: tab.windowId });
  if (!/^https?:/.test(tab.url)) return;
  if (text) {
    chrome.storage.session.set({ [`quote:${tab.windowId}`]: {
      type: 'quote', text: text.slice(0, 16000), title: tab.title, url: tab.url, time: Date.now()
    } });
  }
  chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['selection.js'] }).catch(() => {});
}

chrome.action.onClicked.addListener(tab => showPanel(tab));
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'quote') showPanel(tab, info.selectionText);
});
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'quote' && sender.tab && sender.frameId === 0 && typeof msg.text === 'string') {
    showPanel(sender.tab, msg.text);
  }
});

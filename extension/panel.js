import { $, all, handle, toast, warn } from './ui.js';
import {setupHosted} from './hosted.js';
import { store as vault, guest, session, setupAccount } from './account.js';
import { testProvider, efforts, listModels, modelPrefs, validModel } from './ai.js';
import {presets} from './usage.js';
import {request} from './cloud.js';
import { setupBackup } from './backup.js';
import { reloadClips, setupLibrary } from './library.js';
import { setupChat, attachQuote, refreshModel, useCommand } from './chat.js';
import {setupCommands} from './command-ui.js';
import {setupNotes,refreshNotes} from './notes.js';
import {prepareSync} from './destinations.js';

const {config,drives}=await setupHosted({session,store:vault,guest});
const configured=()=>Boolean((config.allowed && (config.bailianKey||config.hosted.bailian)) || config.openaiKey || config.hosted.openai);
const access=async callback=>callback();

const fields = ['policy','openaiModel','bailianModel','openaiKey','bailianKey'];
function formValues() {
  const values = {allowed:$('allowed').checked,maxOutputTokens:$('maxOutputTokens').valueAsNumber,
    reasoningEffort:$('reasoningEffort').value,syncPrefs:!!session && $('syncPrefs').checked};
  for (const id of fields) values[id] = $(id).value.trim();
  return values;
}

const probes = {};
const effortLabels={auto:'模型默认',none:'关闭',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最高'};
function updateEfforts(wanted=$('reasoningEffort').value){
  const choices=efforts($('openaiModel').value.trim());
  $('reasoningEffort').replaceChildren(...choices.map(id=>new Option(effortLabels[id],id)));
  $('reasoningEffort').value=choices.includes(wanted)?wanted:'auto';
  $('reasoningEffort').disabled=choices.length===1;
}
function showModels(models=presets){
  const model=$('openaiModel').value.trim();
  const choice=$('modelChoice');
  choice.replaceChildren(...models.map(name=>new Option(name,name)),new Option('自定义模型…',''));
  choice.value=models.includes(model)?model:'';
  $('openaiModel').hidden=!!choice.value;
}
$('modelChoice').onchange=()=>{
  const selected=$('modelChoice').value;
  $('openaiModel').hidden=!!selected;
  if(selected)$('openaiModel').value=selected;
  else { $('openaiModel').focus();$('openaiModel').select(); }
  $('openaiModel').dispatchEvent(new Event('input'));
};
$('openaiModel').addEventListener('input',()=>updateEfforts());
let listRequest=0;
function resetModels(){
  listRequest++;
  $('fetchModels').disabled=false;
  showModels();
  $('modelResult').textContent='可选择常用模型、手填 ID 或获取当前密钥的模型列表。';
}
$('openaiKey').addEventListener('input',resetModels);
$('fetchModels').onclick=async()=>{
  const seq=++listRequest;
  $('fetchModels').disabled=true;
  $('modelResult').textContent='正在读取模型…';
  try{
    const models=await listModels({...formValues(),hosted:config.hosted});
    if(seq!==listRequest)return;
    if(!models?.length)throw Error('没有可用模型，请检查权限或手填 ID。');
    showModels(models);
    $('modelResult').textContent='读到 '+models.length+' 个模型，请选择支持 Responses 的文本模型。';
  }catch(e){
    if(seq===listRequest)$('modelResult').textContent=e instanceof TypeError?'读取失败，可手填模型 ID。':e.message;
  }finally{if(seq===listRequest)$('fetchModels').disabled=false}
};
document.addEventListener('prefs-saved',e=>{config.prefVersion=e.detail;config.prefsPending=false});
function providerState(provider) {
  const values = formValues();
  const key = values[provider + 'Key'];
  const status = $(provider + 'Status');
  const button = $(provider + 'Test');
  const plan = provider === 'bailian';
  let reason = '';
  if (values.policy !== 'prefer' && values.policy !== provider) reason = '当前偏好已停用';
  else if (!key && !config.hosted[provider]) reason = '未配置密钥';
  else if (plan && !values.allowed) reason = '待确认套餐适用范围';
  else if (!values[provider + 'Model']) reason = '未填写模型';
  button.disabled = Boolean(reason || probes[provider]?.pending);
  status.dataset.state = probes[provider]?.state || '';
  const saved = key === config[provider + 'Key'] && values[provider + 'Model'] === config[provider + 'Model'];
  status.textContent = reason || probes[provider]?.text || (!key && config.hosted[provider]?'云端托管':saved ? '本机已保存 · 未测试' : '已填写 · 未测试');
}
for (const provider of ['bailian','openai']) {
  const inputs = ['policy',provider + 'Key',provider + 'Model'];
  if (provider === 'bailian') inputs.push('allowed');
  for (const id of inputs) $(id).addEventListener('input', () => {
    delete probes[provider];
    providerState(provider);
  });
  $(provider + 'Test').onclick = async () => {
    const probe = probes[provider] = {pending:true,text:'正在测试…'};
    providerState(provider);
    try {
      probe.text = await testProvider(provider, {...formValues(),hosted:config.hosted});
      probe.state = 'ok';
    } catch (e) {
      probe.text = e.name === 'TimeoutError' ? '测试超时，请重试' : e instanceof TypeError || e instanceof SyntaxError ? '连接失败，请检查网络或接口' : e.message;
      probe.state = 'error';
    } finally {
      probe.pending = false;
      if (probes[provider] === probe) providerState(provider);
    }
  };
}
function configure() {
  for (const id of fields) $(id).value = config[id] || '';
  resetModels();
  updateEfforts(config.reasoningEffort);
  $('maxOutputTokens').value=config.maxOutputTokens;
  $('prefsChoice').hidden=!session;
  $('syncPrefs').checked=!!config.syncPrefs;
  $('allowed').checked = Boolean(config.allowed);
  providerState('bailian');
  providerState('openai');
}

function show(view) {
  if (!$('settings').hidden) {
    if (view === 'settings') return;
    const values = formValues();
    if (fields.some(id => values[id] !== (config[id] || '')) || values.allowed !== Boolean(config.allowed)) {
      delete probes.bailian;
      delete probes.openai;
    }
  }
  for (const pane of all('main')) pane.hidden = pane.id !== view;
  for (const button of all('header [data-view]')) {
    if (button.dataset.view === view) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  if (view === 'library') reloadClips().catch(handle);
  if (view === 'notes') refreshNotes().catch(handle);
  if (view === 'settings') configure();
  else $('configure').reset();
}
for (const button of all('[data-view]')) button.onclick = () => {
  const view = button.dataset.view;
  if (view === 'chat') show(view);
  else access(() => show(view)).catch(handle);
};
const tabs = all('#settings .tabs button');
for (const tab of tabs) tab.onclick = () => {
  for (const item of tabs) {
    item.setAttribute('aria-pressed', item === tab);
    $(item.getAttribute('aria-controls')).hidden = item !== tab;
  }
  $('settings').scrollTop = 0;
};
$('configure').onsubmit = async event => {
  event.preventDefault();
  const values = formValues();
  if ((values.bailianKey || (values.allowed && !config.hosted.bailian)) && !/^sk-sp-[\w-]+$/.test(values.bailianKey)) return warn('请填写 sk-sp- 开头的 Token Plan 专属密钥。');
  if (values.openaiKey && (!/^sk-[\w-]+$/.test(values.openaiKey) || values.openaiKey.startsWith('sk-sp-'))) return warn('请使用正确的 OpenAI 密钥，不要填入百炼密钥。');
  if (!values.openaiModel || !values.bailianModel) return warn('请填写模型名称。');
  if(!validModel(values.openaiModel))return warn('请填写有效的 OpenAI 模型 ID。');
  $('saveAI').disabled=true;
  try {
    const prefs=modelPrefs(values);
    values.prefVersion=config.prefVersion;
    values.prefsPending=values.syncPrefs;
    await vault.write('settings',values);
    Object.assign(config,values);
    $('setup').hidden = configured();
    refreshModel();
    if(values.syncPrefs){
      try{
        const result=await request(session.token,'config',{prefs,version:values.prefVersion});
        if(!result.version)throw Error('服务器未确认版本。');
        values.prefVersion=result.version;
        values.prefsPending=false;
        await vault.write('settings',values);
        Object.assign(config,values);
        document.dispatchEvent(new CustomEvent('prefs-saved',{detail:result.version}));
      }catch(e){
        warn('本机已保存，云端同步未确认。'+(e instanceof TypeError?'请检查网络。':e.message)+' 可在账号页备份或取回设置。');
        return;
      }
    }
    show('chat');
    toast(values.syncPrefs?'设置已保存并同步':'设置已保存在本机');
  } catch (e) { handle(e); } finally { $('saveAI').disabled=false; }
};

setupChat({config, access, openSettings:() => { show('settings'); $('aiTab').click(); }});
$('setup').hidden=configured();
$('setup').onclick=()=>{show('settings');$('aiTab').click()};
$('accountButton').onclick=()=>{show('settings');$('accountTab').click()};
await prepareSync(vault,session,guest,drives);
await setupCommands(id=>useCommand(id).catch(handle));
setupLibrary(vault,drives.dropbox);
setupBackup(vault,drives.baidu);
await setupAccount();
await setupNotes();
if(session){
  const key='hostReturn:'+session.id;
  const source=sessionStorage.getItem(key);
  if(source){
    sessionStorage.removeItem(key);
    $('hostSource').value=source;
    $('hostSource').dispatchEvent(new Event('change'));
    $('accountButton').click();
    $('hostControls').scrollIntoView({block:'start'});
    toast('托管状态已更新');
  }
}
refreshModel();
const { id } = await chrome.windows.getCurrent();
const key = `quote:${id}`;
let lastQuote = 0;
function takeQuote(value) {
  if (!value || value.time <= lastQuote) return;
  lastQuote = value.time;
  chrome.storage.session.remove(key);
  if (Date.now() - value.time > 30000) return;
  show('chat');
  attachQuote(value);
}
chrome.storage.session.onChanged.addListener(changes => takeQuote(changes[key]?.newValue));
takeQuote((await chrome.storage.session.get(key))[key]);

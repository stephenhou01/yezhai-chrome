import { $, all, decorate, handle, toast, warn } from './ui.js';
import { unlock, getHeader } from './vault.js';
import { defaults, testProvider } from './ai.js';
import { setupBackup } from './backup.js';
import { reloadClips, setupLibrary } from './library.js';
import { setupChat, attachQuote, refreshModel } from './chat.js';

let vault, config = { ...defaults };
let onUnlock;

async function access(callback) {
  if (vault) return callback();
  const exists = Boolean(await getHeader());
  onUnlock = callback;
  $('unlockForm').reset();
  $('gateError').textContent = '';
  $('repeatLabel').hidden = exists;
  $('gateTitle').textContent = exists ? '解锁页摘' : '创建加密收藏库';
  $('gateText').textContent = exists ? '输入主密码解锁本机密钥和收藏。关闭侧栏后需要重新解锁。' : '设置至少 10 位的独立主密码。换设备同步或恢复备份时要使用相同的密码，请妥善保管，丢失后无法找回。';
  $('unlockButton').textContent = exists ? '解锁' : '创建并解锁';
  $('gate').showModal();
}
$('gate').onclose = () => { $('unlockForm').reset(); onUnlock = null; };
$('unlockForm').onsubmit = async event => {
  event.preventDefault();
  const create = !$('repeatLabel').hidden;
  const password = $('password').value;
  if (create && password !== $('repeat').value) {
    $('gateError').textContent = '两次输入的主密码不一致。';
    return;
  }
  $('unlockButton').disabled = true;
  try {
    const local = await unlock(password, create);
    const preferences = await local.read('settings');
    const dropbox = await local.read('dropbox');
    const baidu = await local.read('baidu');
    if (!$('gate').open) return;
    vault = local;
    Object.assign(config, preferences);
    decorate($('lock'),'unlock','锁定并清空当前对话');
    $('setup').textContent = '配置 AI 服务与同步';
    $('setup').hidden = Boolean((config.allowed && config.bailianKey) || config.openaiKey);
    refreshModel();
    setupLibrary(vault,dropbox);
    setupBackup(vault,baidu);
    const next = onUnlock;
    $('gate').close();
    await next?.();
  } catch (e) {
    if ($('gate').open) $('gateError').textContent = e.message;
    else handle(e);
  } finally { $('unlockButton').disabled = false; }
};
$('lock').onclick = () => {
  if (!vault) return access(() => toast('已解锁')).catch(handle);
  for (const input of all('input, textarea')) input.value = '';
  location.reload();
};

const fields = ['policy','openaiModel','bailianModel','openaiKey','bailianKey'];
function formValues() {
  const values = {allowed:$('allowed').checked};
  for (const id of fields) values[id] = $(id).value.trim();
  return values;
}

const probes = {};
function providerState(provider) {
  const values = formValues();
  const key = values[provider + 'Key'];
  const status = $(provider + 'Status');
  const button = $(provider + 'Test');
  const plan = provider === 'bailian';
  let reason = '';
  if (values.policy !== 'prefer' && values.policy !== provider) reason = '当前偏好已停用';
  else if (!key) reason = '未配置密钥';
  else if (plan && !values.allowed) reason = '待确认套餐适用范围';
  else if (!values[provider + 'Model']) reason = '未填写模型';
  button.disabled = Boolean(reason || probes[provider]?.pending);
  status.dataset.state = probes[provider]?.state || '';
  const saved = key === config[provider + 'Key'] && values[provider + 'Model'] === config[provider + 'Model'];
  status.textContent = reason || probes[provider]?.text || (saved ? '本机已保存 · 未测试' : '已填写 · 未测试');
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
      probe.text = await testProvider(provider, formValues());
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
  if ((values.bailianKey || values.allowed) && !/^sk-sp-[\w-]+$/.test(values.bailianKey)) return warn('请填写 sk-sp- 开头的 Token Plan 专属密钥。');
  if (values.openaiKey && (!/^sk-[\w-]+$/.test(values.openaiKey) || values.openaiKey.startsWith('sk-sp-'))) return warn('请使用正确的 OpenAI 密钥，不要填入百炼密钥。');
  if (!values.openaiModel || !values.bailianModel) return warn('请填写模型名称。');
  try {
    await vault.write('settings',values);
    Object.assign(config,values);
    $('setup').hidden = Boolean((config.allowed && config.bailianKey) || config.openaiKey);
    refreshModel();
    show('chat');
    toast('设置已加密保存在本机');
  } catch (e) { handle(e); }
};

setupChat({config, access, isOpen:() => Boolean(vault), openSettings:() => { show('settings'); $('aiTab').click(); }});
if (await getHeader()) {
  $('setup').textContent = '解锁密钥与收藏';
  $('setup').onclick = () => access(() => {
    if (!$('setup').hidden) show('settings');
    else toast('已解锁');
  }).catch(handle);
}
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

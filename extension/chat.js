import { $, all, action, element, decorate, handle, copy, toast, warn } from './ui.js';
import { getQuote, getShot, getPage, pageText, shareURL } from './source.js';
import { ask, names, promptFor, checkProvider } from './ai.js';
import { saveClip } from './library.js';
import {usageLabel} from './usage.js';
import {commands} from './commands.js';

const labels = {quote:'划词', shot:'截图', page:'网址'};
const examples = {quote:'请解释这段文字。',shot:'请解释截图中的内容。',page:'请概括这篇网页的核心内容。'};
let app, source, pending, active, busy = false, history = [], recentProvider, manual;

export function setupChat(bindings) {
  app = bindings;
  refreshModel();
}
function modelHint() {
  const provider = $('provider').value;
  const paid = provider === 'openai';
  const label = paid ? (app.config.policy === 'prefer' ? '本次按量付费' : '每次按量付费') : 'Token Plan';
  $('modelHint').classList.toggle('paid',paid);
  $('modelHint').textContent = `${app.config[provider + 'Model']} · ${label}`;
  $('send').title = paid ? '使用 OpenAI 发送（付费）' : '使用百炼发送';
}
$('provider').onchange = modelHint;
export function refreshModel() {
  const policy = app.config.policy;
  $('provider').value = policy === 'openai' ? 'openai' : 'bailian';
  $('provider').disabled = policy !== 'prefer' || busy;
  modelHint();
}
function display() {
  const hasMessages = $('messages').childElementCount > 0;
  $('welcome').hidden = hasMessages || !!source;
  $('session').hidden = !hasMessages && !source;
  $('sessionTitle').textContent = source ? '基于' + labels[source.type] + '提问' : '当前对话';
  $('attachment').hidden = !source;
  $('suggestions').hidden = !source;
  $('prompt').placeholder = source ? '想问什么？也可以直接发送…' : '输入问题，Enter 发送…';
  $('shot').removeAttribute('src');
  $('shot').hidden = !source?.image;
  $('shot').classList.remove('large');
  if (source?.image) $('shot').src = source.image;
  $('sourceName').textContent = source ? labels[source.type] + (source.type === 'page' && source.title ? ' · ' + source.title : '') : '';
  $('preview').textContent = source?.type === 'quote' ? source.text : source?.type === 'page' ? source.url : '';
  $('includePage').hidden = source?.type !== 'page';
  $('includeText').checked = source?.type === 'page' && Boolean(source.text);
  $('excerpt').hidden = !$('includeText').checked;
  $('pageText').textContent = $('excerpt').hidden ? '' : source.text;
}
function attach(value) {
  source = value;
  history = [];
  display();
  $('prompt').focus();
  if(value?.commandId)useCommand(value.commandId).catch(handle);
}
export function attachQuote(value) {
  if (busy) { pending = value; toast('划词已暂存，当前操作结束后引用'); }
  else attach(value);
}
function setBusy(value) {
  busy = value;
  for (const node of all('[data-source],#suggestions button,#remove,#handoff,#includeText,#reset,#prompt')) node.disabled = value;
  $('provider').disabled = value || app.config.policy !== 'prefer';
  $('send').disabled = value && !active;
  decorate($('send'),active ? 'stop' : 'send',active ? '停止生成' : '发送');
  if (!value && pending) { attach(pending); pending = null; }
}
$('remove').onclick = () => attach(null);
$('shot').onclick = () => $('shot').classList.toggle('large');
$('reset').onclick = () => {
  $('prompt').value = '';
  $('messages').replaceChildren();
  attach(null);
  refreshModel();
};
export async function useCommand(id){
  const reference=source;
  const {items,send:direct}=await commands();
  const item=items.find(c=>c.id===id);
  if(!item||busy||!reference||reference!==source)return;
  if($('prompt').value.trim()&&!confirm('替换当前未发送的问题？'))return;
  $('prompt').value = item.prompt;
  $('prompt').focus();
  if(direct)await send();
}
for (const node of all('[data-source]')) node.onclick = async () => {
  const type = node.dataset.source;
  setBusy(true);
  $('captureHint').hidden = type !== 'shot';
  try {
    const item = await ({quote:getQuote,shot:getShot,page:getPage})[type]();
    if (item) {
      if (type === 'page') {
        try { item.text = await pageText(item); }
        catch { toast('未读取到正文，将只发送网址'); }
      }
      attach(item);
    }
  } catch (e) { handle(e); }
  finally { $('captureHint').hidden = true; setBusy(false); }
};
$('includeText').onchange = async () => {
  setBusy(true);
  try {
    const text = $('includeText').checked ? await pageText(source) : '';
    attach({...source, text});
  } catch (e) { $('includeText').checked = false; handle(e); }
  finally { setBusy(false); }
};

function scrollToEnd() { $('reader').scrollTop = $('reader').scrollHeight; }
function begin(question, reference, model) {
  const bubble = element('div',null,'question');
  if (reference) {
    let title = labels[reference.type];
    if (reference.type === 'quote') title += ' · ' + reference.text.slice(0,70);
    if (reference.type === 'page') title += (reference.text ? '与正文 · ' : ' · ') + reference.url;
    bubble.append(element('small',title));
  }
  bubble.append(question);
  const answer = element('div','思考中…','answer');
  $('messages').append(bubble,element('div',model,'answerLabel'),answer);
  display();
  scrollToEnd();
  return answer;
}
function complete({question, reference, model, answer, node}) {
  const savedText = {
    question, answer, model,
    title:reference?.title,
    url:reference?.url ? shareURL(reference.url) : undefined,
    quote:reference?.type === 'quote' ? reference.text : undefined
  };
  node.textContent = answer;
  const actions = element('div',null,'answerActions');
  const save = action('收藏','save',() => {
    if (save.dataset.id) { document.querySelector('[data-view="library"]').click(); return; }
    app.access(async () => {
      save.disabled = true;
      try {
        const id = await saveClip({time:Date.now(), ...savedText});
        save.dataset.id = id;
        save.lastChild.textContent = '已收藏';
        save.classList.add('saved');
      } finally { save.disabled = false; }
    }).catch(handle);
  });
  actions.append(save,action('复制','copy',() => copy(answer)));
  node.after(actions);
  scrollToEnd();
}
document.addEventListener('unsaved',event => {
  for (const button of all('.saved')) {
    if (button.dataset.id !== event.detail) continue;
    delete button.dataset.id;
    button.classList.remove('saved');
    button.lastChild.textContent = '收藏';
  }
});

function makeQuestion() {
  const value = $('prompt').value.trim();
  if (value) return value;
  if (source?.type === 'page' && !source.text) return '请根据以下网址说明可判断的信息，不要假设已读过该网页。';
  return examples[source?.type];
}
async function send() {
  if (active) { active.abort(); return; }
  if (busy) return;
  const question = makeQuestion();
  if (!question) return toast('请输入问题，或添加一段网页内容。');
  const provider = $('provider').value;
  try { checkProvider(provider, app.config); }
  catch (e) { app.openSettings(); warn(e.message); return; }
  const model = names[provider] + ' · ' + app.config[provider + 'Model'];
  const reference = source;
  const node = begin(question,reference,model);
  if (recentProvider !== provider) history = [];
  recentProvider = provider;
  active = new AbortController();
  setBusy(true);
  try {
    let info;
    const modelId=app.config.openaiModel;
    const answer = await ask({provider,config:app.config,question,source:reference,history,signal:active.signal,onInfo:value=>{info=value},onText:text => {
      const reader = $('reader');
      const nearEnd = reader.scrollHeight - reader.scrollTop - reader.clientHeight < 90;
      node.textContent = text;
      if (nearEnd) scrollToEnd();
    }});
    if(info?.limited&&!answer.trim()){
      node.classList.add('error');
      node.textContent='已达到输出上限，尚未生成正文。请调高上限或降低推理强度。';
      node.after(element('div',usageLabel(modelId,info.usage),'usage'));
      scrollToEnd();
      return;
    }
    history = history.concat({role:'user',content:question},{role:'assistant',content:answer}).slice(-6);
    complete({question,reference,model,answer,node});
    if(provider==='openai'){
      node.after(element('div',usageLabel(modelId,info?.usage),'usage'));
      if(info?.limited)node.after(element('div','已达输出上限，回答未完。可继续追问或调高上限。','limitNote'));
      scrollToEnd();
    }
    $('prompt').value = '';
  } catch (e) {
    node.classList.add('error');
    node.textContent = e.name === 'AbortError' ? '已停止生成。' : e instanceof TypeError ? '连接未成功，请检查网络。未切换服务。' : e.message;
    scrollToEnd();
  } finally {
    active = null;
    setBusy(false);
    refreshModel();
    $('prompt').focus();
  }
}
$('send').onclick = () => send().catch(handle);
$('prompt').onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    send().catch(handle);
  }
};

$('handoff').onclick = () => {
  const question = makeQuestion();
  if (!question) return toast('请先输入问题或添加引用。');
  manual = {question,reference:source};
  $('transfer').value = promptFor(question,source);
  $('copyShot').hidden = !source?.image;
  $('manualAnswer').value = '';
  $('manual').showModal();
};
$('copyQuestion').onclick = () => copy($('transfer').value,$('copyQuestion'));
$('copyShot').onclick = async () => {
  try {
    const image = new Image();
    image.src = manual.reference.image;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    canvas.getContext('2d').drawImage(image,0,0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
    $('copyShot').textContent = '已复制截图';
  } catch { warn('未能复制截图，请重试。'); }
};
$('manual').onclose = () => {
  manual = null;
  $('copyShot').textContent = '复制截图';
  $('transfer').value = $('manualAnswer').value = '';
};
$('record').onclick = () => {
  const answer = $('manualAnswer').value.trim();
  if (!answer) return warn('请先粘贴回答。');
  const model = '手动录入';
  const node = begin(manual.question,manual.reference,model);
  complete({...manual,answer,node,model});
  $('manual').close();
  $('prompt').value = '';
};

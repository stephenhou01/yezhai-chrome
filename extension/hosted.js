import {request} from './cloud.js';
import {authorize} from './baidu.js';
import {defaults,modelPrefs,answerIO,AnswerConnectionError} from './ai.js';
import {$,element,action} from './ui.js';

const names={openai:'OpenAI',bailian:'百炼',dropbox:'Dropbox',baidu:'百度网盘'};
const isAI=p=>p==='openai'||p==='bailian';

async function stream(response,onText,onInfo) {
  if(!response.body)throw new AnswerConnectionError('已连接，但托管服务没有返回回答内容。');
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let answer='',buffer='';
  try {
    for(;;){
      const {value,done}=await answerIO(reader.read(),true);
      if(done)throw new AnswerConnectionError('已连接，但回答未传输完。');
      buffer+=value;
      const frames=buffer.split('\n');
      buffer=frames.pop();
      for(const line of frames){
        const frame=JSON.parse(line);
        if(frame.done && (answer.trim()||frame.info?.limited)){
          if(frame.info)onInfo?.(frame.info);
          return answer;
        }
        if(typeof frame.delta!=='string')throw Error('托管请求失败，请检查模型、Key 和额度。未切换服务。');
        answer+=frame.delta;
        onText(answer);
      }
    }
  }finally{await reader.cancel().catch(()=>{})}
}

export function aiAdapter(invoke) {
  return {
    async test(model){return (await invoke('test',{model})).message},
    async models(){return (await invoke('models')).models},
    async ask({model,question,source,history,signal,onText,onInfo,options}){
      const selected=source?.type==='shot'?{type:'shot',image:source.image}:
        source?.type==='quote'?{type:'quote',text:source.text}:
        source?.type==='page'?{type:'page',text:source.text,url:source.url}:null;
      const response=await answerIO(invoke('ask',{model,question,history,source:selected,...options},{signal,stream:true}));
      return stream(response,onText,onInfo);
    }
  };
}

export function driveAdapter(invoke) {
  return {
    test:()=>invoke('test'),
    list:async prefix=> (await invoke('list',{notes:prefix?.startsWith('yez-notes-v1-')})).files,
    read:file=>invoke('read',{file,notes:file.name.startsWith('yez-notes-v1-')}),
    write:(name,data)=>invoke('write',{name,data,notes:name.startsWith('yez-notes-v1-')}),
    async backup(file){
      const {clips}=JSON.parse(await file.text());
      const parts=[];
      let group=[],size=0;
      for(const clip of clips){
        const bytes=new Blob([JSON.stringify(clip)]).size+1;
        if(bytes>3900000)throw Error('单条收藏过大，请使用本地导出。');
        if(size+bytes>3900000 || group.length>=30000){parts.push(group);group=[];size=0}
        group.push(clip);size+=bytes;
      }
      if(group.length)parts.push(group);
      const saved=[];
      for(const items of parts)saved.push((await invoke('backup',{data:{clips:items}})).name);
      return saved.join('、');
    },
    testUpload:async()=> (await invoke('test-upload')).name
  };
}

export async function setupHosted({session,store,guest}) {
  const settings=await store.read('settings');
  const config={...defaults,...settings,hosted:{}};
  const local={dropbox:await store.read('dropbox'),baidu:await store.read('baidu')};
  const drives={...local};
  if(!session)return {config,drives};
  const call=(action,body,options)=>request(session.token,action,body,options);
  const status=$('hostMessage');
  let connections,remote,sharing;
  const version=await store.get('resourceVersion');
  config.verifySource=async()=>{
    if((await guest.read('session'))?.token!==session.token||await store.get('resourceVersion')!==version)
      throw Error('账号或资源来源已更改，请重新打开侧栏。');
  };
  const saveSources=async(group,values)=>{
    $('applySources').disabled=true;
    try{
      await config.verifySource();
      await store.commitResources(version,group,values);
      sessionStorage.setItem('showSharing','1');
      location.reload();
    }catch(e){
      $('memberInfo').textContent=e.message;
      $('applySources').disabled=false;
    }
  };
  config.pausedDrives=[];
  const pauseDrive=key=>{drives[key]=null;config.pausedDrives.push(key)};
  const last=await store.get('lastResources');
  const previous=last&&await store.get('resources:'+last);
  function unavailable(){
    const blocked=['bailian','openai'].filter(k=>previous?.[k]||previous?.ai);
    if(blocked.length){
      config.blockedProviders=blocked;
      status.textContent='共享来源暂不可用。请刷新，或在账号里重新选择资源来源。';
    }
    for(const provider of ['dropbox','baidu'])if(previous?.[provider])pauseDrive(provider);
  }
  try{
    const result=await call('connections',{}, {timeout:10000});
    connections=result.connections||[];
    sharing=result.sharing;
    $('invitation').hidden=!!sharing;
    remote=result.config;
  }catch{
    config.connectionsUnavailable=true;
    status.textContent='未能读取托管状态，仍可使用本机配置。联网后请刷新。';
    unavailable();
    if(config.pausedDrives.length){
      $('sharing').hidden=false;
      $('memberInfo').textContent='无法确认共享网盘，备份已暂停。请联网后刷新托管状态。';
      $('applySources').hidden=true;
    }
    $('retryHosts').hidden=false;
    $('retryHosts').onclick=()=>location.reload();
    return {config,drives};
  }
  if(connections.some(c=>c.provider==='baidu') && await store.get('preferHostedBaidu')){
    local.baidu=drives.baidu=null;
  }
  const saved=Object.fromEntries(connections.map(c=>[c.provider,c]));
  const ai=connections.find(c=>isAI(c.provider));
  if(!settings && ai)config.policy=ai.policy;
  for(const c of connections){
    const {provider,revision}=c;
    const invoke=(op,data={},options={})=>call('gateway',{provider,revision,op,...data},{timeout:140000,...options});
    if(isAI(provider)){
      config.hosted[provider]=aiAdapter(invoke);
      if(!settings)config[provider+'Model']=c.model;
      if(!settings && provider==='openai'){
        config.maxOutputTokens=c.maxOutputTokens??defaults.maxOutputTokens;
        config.reasoningEffort=c.reasoningEffort??defaults.reasoningEffort;
      }
      if(provider==='bailian' && !settings)config.allowed=c.allowed;
      $(provider+'Key').placeholder='已托管 '+c.mask+'，留空使用';
    }else if(!local[provider] && !await store.get('paused:'+revision)){
      const state=await store.get('drive:'+revision);
      drives[provider]={...c,account:revision,binding:revision,hosted:driveAdapter(invoke),
        expiresAt:c.renewable?Number.MAX_SAFE_INTEGER:c.expiresAt,...state};
    }
  }

  // Only restore onto a fresh profile or a device that opted in. Never replace unsynced edits.
  if(remote && (!settings || (settings.syncPrefs && !settings.prefsPending && settings.prefVersion!==remote.version))){
    Object.assign(config,modelPrefs(remote.prefs),{prefVersion:remote.version,syncPrefs:true});
    await store.write('settings',{...settings,...modelPrefs(config),allowed:!!config.allowed,
      prefVersion:remote.version,syncPrefs:true});
  }
  config.prefVersion??=remote?.version;

  async function change(task){
    $('hostControls').disabled=true;
    status.textContent='正在更新托管…';
    try{
      await task();
      sessionStorage.setItem('hostReturn:'+session.id,$('hostSource').value);
      location.reload();
    }catch(e){
      status.textContent=e instanceof TypeError?'网络连接失败，未确认更新。':e.message;
      $('hostControls').disabled=false;
    }
  }
  async function save(provider){
    const c=saved[provider];
    const source=$('hostSource').value==='guest'?guest:store;
    let data;
    if(isAI(provider)){
      const prefs={...defaults,...await source.read('settings')};
      const key=prefs[provider+'Key'];
      if(!key)throw Error('此来源没有保存 '+names[provider]+' 密钥，请先保存 AI 设置或切换来源。');
      if(provider==='bailian' && !prefs.allowed)throw Error('请先在 AI 设置中确认百炼套餐适用范围。');
      data={key,...modelPrefs(prefs),allowed:!!prefs.allowed};
    }else{
      const grant=await source.read(provider);
      if(!grant)throw Error('此来源没有本机授权，请先连接网盘或切换来源。');
      const {clientId,refresh,appName,token,expiresAt,sync}=grant;
      if(provider==='baidu' && Date.now()>=expiresAt)throw Error('百度网盘授权已过期，请重新授权。');
      data=provider==='dropbox'?{clientId,refresh}:{clientId,appName,token,expiresAt,sync:!!sync};
    }
    await call('host',{provider,revision:c?.revision??null,data});
  }

  const list=$('hostList');
  for(const [provider,name] of Object.entries(names)){
    const c=saved[provider];
    const row=element('div',null,'hostRow');
    const info=element('div');
    info.append(element('strong',name));
    const localOnly=isAI(provider)?config[provider+'Key']:local[provider];
    let label=c?(c.mask|| (c.renewable?'自动续期':c.expiresAt?new Date(c.expiresAt).toLocaleDateString('zh-CN')+' 到期':'可自动刷新')):'未托管';
    if(c)label+=' · '+(localOnly?'本机直连':!isAI(provider)&&!drives[provider]?'本机已断开':'托管中');
    else if(localOnly)label+=' · 已有本机配置';
    info.append(element('small',label));
    row.append(info);
    const put=action(c?'替换':'托管',null,()=>{
      const source=$('hostSource').value==='guest'?'游客库':'当前账号本机';
      const note=isAI(provider)?'其他设备可使用此密钥并消耗额度。':'其他设备可通过该授权同步账号收藏。';
      if(confirm(`将${source}的 ${name} 凭证${c?'替换到':'托管至'} ${session.email}？${note}本机原凭证保留。侧栏会重新加载。`))change(()=>save(provider));
    });
    row.append(put);
    if(c){
      if(!isAI(provider) && !drives[provider])row.append(action('恢复',null,()=>change(()=>store.put('paused:'+c.revision,false))));
      const remove=action('移除',null,()=>{
        if(confirm('移除 '+name+' 的云端凭证？所有设备将无法再通过页摘云调用此凭证。本机直连和第三方原授权保留。'))
          change(()=>call('unhost',{provider,revision:c.revision}));
      });
      remove.className='danger';
      row.append(remove);
    }
    list.append(row);
  }
  const grant=local.baidu||saved.baidu;
  $('longClient').value=grant?.clientId||'';
  $('longName').value=grant?.appName||'';
  $('longRedirect').value=chrome.identity.getRedirectURL('baidu');
  $('hostSource').onchange=async()=>{
    const source=$('hostSource').value==='guest'?guest:store;
    const info=await source.read('baidu')||saved.baidu;
    $('longClient').value=info?.clientId||'';
    $('longName').value=info?.appName||'';
    $('longSecret').value='';
  };
  $('longBaidu').onclick=()=>{
    const clientId=$('longClient').value.trim(),appName=$('longName').value.trim(),clientSecret=$('longSecret').value.trim();
    if(!clientSecret){status.textContent='请填写百度应用的 SecretKey。';return}
    if(!confirm('为 '+session.email+' 托管百度应用密钥和可续期授权？已有百度托管将被替换。'))return;
    $('longSecret').value='';
    change(async()=>{
      const result=await authorize(clientId,appName,$('longRedirect').value,'code');
      await call('host',{provider:'baidu',revision:saved.baidu?.revision??null,
        data:{...result,clientSecret,sync:$('longSync').checked}});
      if(local.baidu)await store.put('preferHostedBaidu',true);
    });
  };
  if(!sharing){
    if(last){
      unavailable();
      $('sharing').hidden=false;
      $('sharing').querySelector('h2').textContent='共享关系已结束';
      $('memberInfo').textContent='请确认切换回个人配置。原有网盘备份设置将恢复。';
      $('applySources').textContent='恢复使用自己的资源';
      $('applySources').onclick=()=>saveSources(null);
    }
    return {config,drives};
  }
  const active={...config,hosted:{...config.hosted},sharedProviders:[],blockedProviders:[]};
  const choiceKey='resources:'+sharing.id;
  const selected=last&&last!==sharing.id?
    Object.fromEntries(Object.keys(names).filter(k=>previous?.[k]||(isAI(k)&&previous?.ai)).map(k=>[k,'pending'])):
    await store.get(choiceKey)||{};
  if(selected.ai){
    // An old combined choice never authorizes a newly added provider.
    for(const k of ['bailian','openai'])if(sharing.shares[k])selected[k]='shared';
  }
  const services=sharing.services;
  const choices={};
  $('sharing').hidden=false;
  $('memberInfo').textContent=sharing.paused?'共享已暂停。个人凭证仍可管理。':
    '共享凭证仅可使用。每项都可以切换为「我自己的」，个人设置会保留。共享网盘的持有人可以读取明文备份。';
  for(const [key,label] of Object.entries({bailian:'百炼 Token Plan',openai:'OpenAI API Key',baidu:'百度网盘',dropbox:'Dropbox'})){
    const service=services.find(v=>v.provider===key);
    const available=!!service;
    const control=element('label',label),select=element('select');
    select.id='source-'+key;
    const value=service?.binding||'shared';
    const other=available?'邀请人':sharing.shares[key]?'暂不可用':'未共享';
    select.append(new Option('我自己的',''),new Option(other,value));
    select.options[1].disabled=!available;
    const pending=selected[key]&&(!available||selected[key]!==value);
    if(pending){
      const prompt=new Option(available?'已变更，请确认':'共享已停用','pending');
      prompt.disabled=true;
      select.append(prompt);
      select.value='pending';
      if(isAI(key))active.blockedProviders.push(key);
      else pauseDrive(key);
    }
    select.disabled=!available&&!selected[key];
    if(available&&selected[key]===value)select.value=value;
    choices[key]=select;
    control.append(select);
    $('shareChoices').append(control);
    if(pending||!available||!select.value)continue;
    if(isAI(key)){
      const {provider,revision}=service;
      active.sharedProviders.push(provider);
      active[provider+'Key']='';
      active.hosted[provider]=aiAdapter((op,data,options)=>call('gateway',
        {provider,revision,op,...data,delegated:true},{timeout:140000,...options}));
      if(provider==='bailian')active.allowed=true;
      else{
        if(service.model&&service.model!==active.openaiModel){
          active.openaiModel=service.model;
          active.reasoningEffort='auto';
        }
        active.maxOutputTokens=Math.min(active.maxOutputTokens,service.maxOutputTokens);
      }
    }else{
      const {provider,revision,binding}=service;
      const state=await store.get('drive:'+binding);
      const mirror=async notes=>{
        if((await store.get(choiceKey))?.[provider]!==binding)throw Error('备份来源已变更，请重新打开侧栏。');
        return call('gateway',{provider,revision,binding,op:'mirror',notes,delegated:true},{timeout:140000});
      };
      drives[provider]={account:binding,binding,revision:binding,shared:true,hosted:{mirror},
        renewable:true,expiresAt:Number.MAX_SAFE_INTEGER,sync:!!state?.sync};
    }
  }
  if(active.sharedProviders.length){
    const labels=active.sharedProviders.map(k=>names[k]).join('、');
    $('memberInfo').append(element('strong',' 当前共享 · '+labels));
    $('configure').prepend(element('p','正在使用邀请人的 '+labels+'。这里填写和测试的密钥仅属于你自己。要使用自己的密钥，请在「账号 → 资源来源」切换。','caption'));
    const hasBailian=active.allowed&&(active.bailianKey||active.hosted.bailian);
    const hasOpenAI=active.openaiKey||active.hosted.openai;
    if(active.policy==='prefer'&&!hasBailian&&hasOpenAI)active.policy='openai';
    if(active.policy==='prefer'&&!hasOpenAI&&hasBailian)active.policy='bailian';
    if(active.policy!=='prefer'&&!active.sharedProviders.includes(active.policy))
      $('memberInfo').append('。请在「模型配置」调整提问偏好以使用共享服务。');
  }
  if(active.blockedProviders.length)
    $('memberInfo').append(' '+active.blockedProviders.map(k=>names[k]).join('、')+' 共享已停用，请改用自己的凭证。');
  if(config.pausedDrives.length)
    $('memberInfo').append(' '+config.pausedDrives.map(k=>names[k]).join('、')+' 来源已变更，备份暂停。请重新选择来源并保存。');
  $('applySources').onclick=()=>saveSources(sharing.id,Object.fromEntries(
    Object.entries(choices).map(([k,v])=>[k,v.value])
  ));
  return {config,drives,active:active.sharedProviders.length||active.blockedProviders.length?active:config};
}

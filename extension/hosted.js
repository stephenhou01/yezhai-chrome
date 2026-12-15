import {request} from './cloud.js';
import {authorize} from './baidu.js';
import {defaults,modelPrefs} from './ai.js';
import {$,element,action} from './ui.js';

const names={openai:'OpenAI',bailian:'百炼',dropbox:'Dropbox',baidu:'百度网盘'};
const isAI=p=>p==='openai'||p==='bailian';

async function stream(response,onText,onInfo) {
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let answer='',buffer='';
  try {
    for(;;){
      const {value,done}=await reader.read();
      if(done)throw Error('托管连接中断，请重试。');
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
  }finally{await reader.cancel()}
}

export function aiAdapter(invoke) {
  return {
    async test(model){return (await invoke('test',{model})).message},
    async models(){return (await invoke('models')).models},
    async ask({model,question,source,history,signal,onText,onInfo,options}){
      const selected=source?.type==='shot'?{type:'shot',image:source.image}:
        source?.type==='quote'?{type:'quote',text:source.text}:
        source?.type==='page'?{type:'page',text:source.text,url:source.url}:null;
      const response=await invoke('ask',{model,question,history,source:selected,...options},{signal,stream:true});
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
  let connections,remote;
  try{
    const result=await call('connections',{}, {timeout:10000});
    connections=result.connections||[];
    remote=result.config;
  }catch{
    status.textContent='未能读取托管状态，仍可使用本机配置。联网后请刷新。';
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
  return {config,drives};
}

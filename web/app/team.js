'use client';
import {useState,useEffect} from 'react';

const scopes={bailian:'百炼 Token Plan',openai:'OpenAI API Key',baidu:'百度网盘',dropbox:'Dropbox'};
const readShares=f=>Object.fromEntries(Object.keys(scopes).map(k=>[k,f.has(k)]));
export const summary=s=>Object.keys(scopes).filter(k=>s?.[k]).map(k=>scopes[k]).join('、')||'仅 Neon 空间';
function Permissions({shares}){
  return <fieldset className="scope"><legend>允许使用的资源</legend>
    {Object.entries(scopes).map(([k,label])=><label key={k}>
      <input type="checkbox" name={k} defaultChecked={!!shares?.[k]}/>{label}
    </label>)}
  </fieldset>
}
const format=n=>Number(n||0).toLocaleString('zh-CN');
const size=n=>(n/1048576).toLocaleString('zh-CN',{maximumFractionDigits:2});
function Limit({name,label,value,min=0,max}){
  return <label>{label}<input required type="number" name={name} defaultValue={value} min={min} max={max}/></label>;
}
function Member({m,save,busy}){
  return <details className="member">
    <summary>{m.email} · {m.paused?'已暂停':'使用中'}</summary>
    <p>今日 {m.today} / {m.daily} 次 · 同步 {size(m.bytes)} / {m.space_mb} MiB<br/>
      本月 {format(m.requests)} 次，输入 {format(m.input)}，输出 {format(m.generated)} Token<br/>
      预留 {format(m.reserved)} Token · 估算 ${m.usd.toFixed(4)}{m.unpriced>0&&'（另有 '+m.unpriced+' 次无定价）'}</p>
    <form key={m.version} onSubmit={e=>{
      e.preventDefault();
      const fields=new FormData(e.currentTarget);
      const limits=Object.fromEntries(['daily','monthly','output','space_mb'].map(k=>[k,Number(fields.get(k))]));
      save('member',{...limits,shares:readShares(fields),id:m.id,version:m.version,model:fields.get('model').trim(),paused:m.paused});
    }}>
      <Permissions shares={m.shares}/>
      <label>指定 OpenAI 模型<input name="model" maxLength={128} defaultValue={m.model} placeholder="留空允许自选"/></label>
      <div className="pair">
        <Limit label="每日提问次数" name="daily" value={m.daily} max={100000}/>
        <Limit label="每月总 Token" name="monthly" value={m.monthly} max={1e9}/>
        <Limit label="单次输出上限" name="output" value={m.output} min={16} max={128000}/>
        <Limit label="个人空间 MiB" name="space_mb" value={m.space_mb} max={1048576}/>
      </div>
      <button disabled={busy}>保存权限和额度</button>
    </form>
    <div className="links">
      <button className="link" disabled={busy} onClick={()=>save('member',{...m,paused:!m.paused})}>{m.paused?'恢复共享':'暂停共享'}</button>
      <button className="link danger" disabled={busy} onClick={()=>{
        if(confirm('解除 '+m.email+' 的共享权限？对方仍保留自己的账号和内容。'))save('remove-member',{id:m.id,version:m.version});
      }}>移除子账号</button>
    </div>
  </details>;
}

export default function Team({data,cloud,reload,run,busy,notice}){
  const [generation,setGeneration]=useState(0);
  const [url,setUrl]=useState(''),[issued,setIssued]=useState(null);
  useEffect(()=>{
    if(location.hash==='#team'&&data?.role==='owner'){
      const panel=document.getElementById('team');
      panel.open=true;panel.scrollIntoView({block:'start'});
    }
  },[data?.role]);
  if(!data?.role)return null;
  if(data.role==='member')return <div className="team card">
    <strong>子账号 · {data.paused?'共享已暂停':'共享服务已启用'}</strong>
    <p>今日提问 {data.today} / {data.daily} 次<br/>本月 {format(data.tokens)} / {format(data.monthly)} Token，另预留 {format(data.reserved)}。</p>
    <p>可用资源 · {summary(data.shares)}。在插件「账号」里可为每项选择自己的凭证或邀请人的服务。主账号可查看邮箱和用量，使用共享网盘时也能看到明文备份。</p>
  </div>;
  const save=(action,body)=>run(async()=>{
    let result;
    try{result=await cloud(action,body)}
    catch(error){
      if(error.status===409)await reload();
      throw error;
    }
    if(action==='invite'){
      setIssued(body.shares);
      setUrl(location.origin+'/#invite='+result.token);
      setGeneration(n=>n+1);
    }
    if(action==='cancel-invite')setUrl('');
    await reload();
    notice(action==='invite'?'邀请已生成，请复制链接。':'已更新。');
  });
  const bytes=data.members.reduce((n,m)=>n+m.bytes,0);
  return <details className="team" id="team">
    <summary>邀请与子账号管理 · {data.members.length}</summary>
    <p>Neon 为主库，账号内容独立。四项默认关闭。子账号只能使用授权服务，看不到你的密钥和网盘凭证，随时可以换成自己的。共享 AI 消耗你的额度。网盘仅接收对方主动开启的明文备份。每位新成员默认每天 50 次、每月 100 万 Token、单次最多输出 4096 Token、空间 100 MiB。邀请链接持有人验证邮箱后可加入。</p>
    <form id="inviteForm" onSubmit={e=>{
      e.preventDefault();
      const f=new FormData(e.currentTarget);
      save('invite',{shares:readShares(f),days:Number(f.get('days')),uses:Number(f.get('uses'))});
    }}>
      <Permissions key={generation}/>
      <div className="pair">
        <label>有效期<select name="days" defaultValue="7">{[1,7,30,0].map(n=><option key={n} value={n}>{n?n+' 天':'永久有效'}</option>)}</select></label>
        <Limit label="可加入人数" name="uses" value={1} min={1} max={100}/>
      </div>
      <button disabled={busy}>生成邀请链接</button>
    </form>
    {url&&<div className="card"><strong>已授权 · {summary(issued)}</strong><label>只显示一次，请妥善保存<input readOnly value={url} onFocus={e=>e.target.select()}/></label>
      <button disabled={busy} onClick={()=>run(async()=>{await navigator.clipboard.writeText(url);notice('链接已复制。')})}>复制邀请链接</button></div>}
    {data.invites.map(i=><div className="line" key={i.id}>
      <span>{summary(i.shares)}<br/>{i.expires_at?new Date(i.expires_at).toLocaleString('zh-CN')+' 到期':'长期有效'} · 已用 {i.used}/{i.max_uses}</span>
      <button className="link" disabled={busy} onClick={()=>save('cancel-invite',{id:i.id})}>撤销邀请</button></div>)}
    <form onSubmit={e=>{e.preventDefault();save('pool',{space_mb:Number(new FormData(e.currentTarget).get('space_mb'))})}}>
      <Limit label={'子账号共享空间 MiB · 已用 '+size(bytes)} name="space_mb" value={data.space_mb} min={1} max={1048576}/>
      <button className="link" disabled={busy}>保存总容量</button>
    </form>
    <p>按北京时间统计。每次提问先预留输入和最大输出量，收到用量后结算，未返回用量时保留预留值。费用仅供参考。单次输出还受托管设置限制。</p>
    {data.members.map(m=><Member key={m.id} m={m} save={save} busy={busy}/>)}
    <button className="link" disabled={busy} onClick={()=>run(reload)}>刷新用量</button>
  </details>;
}

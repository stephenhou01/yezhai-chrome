'use client';
import Team,{summary} from './team';
import {useEffect,useState} from 'react';
import {createAuthClient} from '@neon/auth/next';
const auth=createAuthClient();
const titles={login:'登录页摘',register:'注册账号',verify:'验证邮箱',forgot:'找回密码',reset:'重设密码',home:'我的账号'};
const submit={login:'登录',register:'注册并发送验证码',verify:'验证邮箱',forgot:'发送验证码',reset:'保存新密码'};
const services={openai:'OpenAI',bailian:'百炼',dropbox:'Dropbox',baidu:'百度网盘'};
const callback='https://eafjanbmbhkipihmlkfifdaackbjbapc.chromiumapp.org/yezhai';
async function cloud(action,body={}) {
  const res=await fetch('/api/cloud/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await res.json().catch(()=>null);
  if(!res.ok||!data)throw Object.assign(Error(data?.error||'云端操作失败，请重新登录或稍后再试。'),{status:res.status});
  return data;
}
export default function Page(){
  const [mode,setMode]=useState('login'),[email,setEmail]=useState(''),[link,setLink]=useState(null);
  const [msg,notice]=useState(''),[busy,setBusy]=useState(true),[stats,setStats]=useState(null);
  const [team,setTeam]=useState(null),[invite,setInvite]=useState('');
  const [inviter,setInviter]=useState('');
  const reload=async()=>setTeam(await cloud('team'));
  function clearInvite(){sessionStorage.removeItem('invite');setInvite('')}
  const [connections,setConnections]=useState([]);
  const [backups,setBackups]=useState([]);
  const [devices,setDevices]=useState([]),[trash,setTrash]=useState([]);
  function go(m,text=''){setMode(m);notice(text)}
  async function home(user) {
    setEmail(user.email);go('home');
    const [data,deviceList,removed,days,managed]=await Promise.all(['status','devices','trash','backups','connections'].map(a=>cloud(a)));
    setStats(data);await reload();setDevices(deviceList);setConnections(managed.connections||[]);setTrash(removed);setBackups(days);
  }
  useEffect(()=>{
    const token=new URLSearchParams(location.hash.slice(1)).get('invite');
    if(token!==null){
      history.replaceState(null,'',location.pathname+location.search);
      if(!/^[\w-]{43}$/.test(token)){clearInvite();notice('邀请链接格式不正确。')}
      else sessionStorage.setItem('invite',token);
    }
    const pending=sessionStorage.getItem('invite');
    if(pending){
      setInvite(pending);go('register');
      cloud('invite-preview',{token:pending}).then(info=>{
        if(info.valid)setInviter(info);
        else {clearInvite();notice('邀请已过期、被撤销或名额已满。请向主账号索取新链接。')}
      }).catch(()=>notice('暂时无法核对邀请，请刷新后重试。'));
    }
    const q=new URLSearchParams(location.search), state=q.get('state'),challenge=q.get('challenge');
    if(/^[\w-]{43}$/.test(challenge||'') && /^[a-f0-9-]{36}$/.test(state||'')) setLink({state,challenge});
    auth.getSession().then(({data,error})=>{
      if(error) throw Error();
      if(data?.user?.emailVerified) return home(data.user);
    }).catch(()=>notice('暂时无法读取账号，请刷新重试。')).finally(()=>setBusy(false));
  },[]);
  async function run(fn) {
    if(busy)return;
    setBusy(true);notice('');
    try { await fn(); }
    catch(e) { notice(e.message?.match(/^[\u4e00-\u9fff]/)?e.message:'连接失败，请稍后重试。'); }
    finally {setBusy(false)}
  }
  async function download({day,total}){
    let after='00000000-0000-0000-0000-000000000000';
    const clips=[];
    for(;;){
      const page=await cloud('snapshot',{day,after});
      clips.push(...page.items);
      if(!page.more)break;
      after=page.after;
    }
    if(clips.length!==total)throw Error('备份数量不符，请刷新后重试。');
    const file=new Blob([JSON.stringify({format:'yezhai-backup-v2',time:Date.parse(day+'T19:00:00Z'),clips})],{type:'application/json'});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(file);a.download='yezhai-'+day+'.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  function sendReset(){
    return auth.emailOtp.sendVerificationOtp({email,type:'forget-password'});
  }
  function onSubmit(e) {
    e.preventDefault();
    const fields=new FormData(e.currentTarget);
    const password=fields.get('password'),otp=fields.get('otp');
    run(async()=>{
      if(mode==='forgot'){
        const {error}=await sendReset();
        if(error && error.status!==404) throw Error('暂时无法发送验证码，请稍后再试。');
        return go('reset','如果该邮箱已注册，你将收到重置验证码。');
      }
      if(mode==='reset'){
        const {error}=await auth.emailOtp.resetPassword({email,otp,password});
        if(error) throw Error('重置失败，请检查验证码和新密码。');
        return go('login','密码已更新，请用新密码登录。');
      }
      if(mode==='register'){
        const {error}=await auth.signUp.email({email,password,name:'页摘读者'});
        if(error)throw Error('注册未完成，请检查邮箱和密码，或尝试登录。');
        return go('verify','请输入注册邮箱收到的验证码。');
      }
      const {error}=mode==='verify'?await auth.emailOtp.verifyEmail({email,otp}):await auth.signIn.email({email,password});
      if(error?.code==='EMAIL_NOT_VERIFIED')return go('verify','请先验证邮箱。');
      if(error)throw Error(mode==='verify'?'验证码错误或已过期。':'登录失败，请检查邮箱和密码。');
      const {data}=await auth.getSession();
      if(!data?.user?.emailVerified)return go('login','请重新登录以继续。');
      await home(data.user);
    });
  }
  const coded=['verify','reset'].includes(mode);
  return <main>
    <aside><header><img width="42" height="42" src="/icon.png" alt=""/>页摘</header>
      <div className="intro"><h1>读过的好内容，<br/>换台电脑也能找回。</h1>
      <p>在 Chrome 侧栏开启同步，随时取回收藏的问答、引用和来源。</p></div>
      <svg viewBox="0 0 340 160" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <path fill="#99cbbb" d="M20 41 Q95 21 164 53 Q225 18 310 41 L310 139 Q220 120 164 149 Q98 124 20 139Z"/>
        <path fill="#fffef5" d="M31 30Q92 5 164 47 Q221 6 299 30V126 Q221 105 164 140 Q92 105 31 126Z"/>
        <path d="M164 47V140M52 51q35-10 86 9M52 69q39-9 86 9M52 87q25-5 46 0M190 81q46-19 86-11M190 98q34-13 62-11" stroke="#78ae9e"/>
        <path fill="#ffbc68" d="M237 16q14-3 32 0v52l-16-10-16 10z"/><path d="M128 4v22m-11-11h22M305 9v16m-8-8h16"/>
      </svg>
    </aside>
    <section><div className="content">
      <h2>{titles[mode]}</h2>
      {invite&&<div className="card">
        <strong>{inviter?inviter.host+' 邀请你成为页摘子账号':'正在确认邀请…'}</strong>
        <p>注册并验证邮箱，或登录已有账号后确认加入。共享凭证仅可使用，可随时切换回自己的。主账号能看到你的邮箱和用量。收藏与便签按账号存入 Neon。选用共享网盘后，网盘持有人能看到明文备份。</p>
        <p>{inviter&&('邀请共享 · '+summary(inviter.shares))}</p>
        {mode==='home'&&<button disabled={busy||!inviter} onClick={()=>run(async()=>{
          await cloud('join',{token:invite});clearInvite();await home({email});notice('已加入，请重新打开插件侧栏。');
        })}>用 {email} 加入</button>}
        <button disabled={busy} className="link" onClick={clearInvite}>忽略邀请</button>
      </div>}
      {mode==='home'?<>
        <p className="address">{email}</p>
        {link && <><p>允许本机的页摘插件连接此账号？此设备能使用已托管的 AI 额度和网盘授权，包括已开启的网盘同步。登录后收藏和便签会自动同步至 Neon。</p>
        <button disabled={busy} onClick={()=>run(async()=>{
          const {code}=await cloud('authorize',{challenge:link.challenge});
          location.assign(callback+'?'+new URLSearchParams({code,state:link.state}));
        })}>连接页摘插件</button></>}
        {stats && <><div className="count">云端收藏 <b>{stats.count} 条</b></div>
          <Team data={team} cloud={cloud} reload={reload} run={run} busy={busy} notice={notice}/>
          <details><summary>凭证托管 · {connections.length}</summary>
            <p>在插件的「账号」页添加或替换凭证。移除后，所有设备将失去这份托管授权，本机保存的原凭证不受影响。</p>
            {connections.map(c=><div key={c.provider} className="line">
              <span>{services[c.provider]} · {c.mask || (c.expiresAt && !c.renewable?new Date(c.expiresAt).toLocaleDateString('zh-CN')+' 到期':'可自动续期')}</span>
              <button className="link" disabled={busy} onClick={()=>run(async()=>{
                if(!confirm('从此账号移除 '+services[c.provider]+' 的托管凭证？'))return;
                await cloud('unhost',{provider:c.provider,revision:c.revision});await home({email});
              })}>移除</button>
            </div>)}
          </details>
          <details><summary>已连接设备 · {devices.length}</summary>
            {devices.map(d=><div className="line" key={d.id}>Chrome · {new Date(d.issued_at).toLocaleString('zh-CN')}
              <button disabled={busy} className="link" onClick={()=>run(async()=>{await cloud('revoke',{id:d.id});await home({email})})}>撤销</button></div>)}
          </details>
          <details><summary>历史备份 · {backups.length}</summary>
            <p>每日保存非空云端收藏，保留 30 天。下载的 JSON 为明文，在插件「账号」中导入可补回缺失收藏。</p>
            {backups.map(d=><div className="line" key={d.day}>{new Date(d.day+'T19:00:00Z').toLocaleDateString('zh-CN')} · {d.total} 条<button disabled={busy} className="link" onClick={()=>run(()=>download(d))}>下载</button></div>)}
          </details>
          <details><summary>最近删除 · {stats.removed}</summary>
            <p>可恢复 30 天内删除的云端收藏，最多显示最近 100 条。恢复后请在插件同步。</p>
            {trash.map(d=><div className="line" key={d.id}>{d.question}<button disabled={busy} className="link" onClick={()=>run(async()=>{await cloud('recover',{id:d.id});await home({email})})}>恢复</button></div>)}
          </details></>}
        <button disabled={busy} className="link" onClick={()=>run(async()=>{const {error}=await auth.signOut();if(error)throw Error();setStats(null);setTeam(null);setConnections([]);setDevices([]);setTrash([]);go('login')})}>退出此会话及关联插件</button>
      </>:<>
        <p>{link?'登录后即可连接 Chrome 侧栏':'使用邮箱管理你的页摘账号'}</p>
        <form onSubmit={onSubmit} key={mode}>
          <label>邮箱地址<input type="email" autoComplete="email" placeholder="name@example.com" value={email} onChange={e=>setEmail(e.target.value.trim())} required readOnly={coded} maxLength="254"/></label>
          {coded && <label>邮箱验证码<input name="otp" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength="6" placeholder="6 位数字"/></label>}
          {!['forgot','verify'].includes(mode) && <label>{mode==='reset'?'新密码':'密码'}<input name="password" autoComplete={mode==='login'?'current-password':'new-password'} type="password" placeholder="至少 8 位字符" required minLength="8" maxLength="128"/></label>}
          <button disabled={busy||!!(invite&&!inviter)}>{busy?'请稍候…':submit[mode]}</button>
        </form>
        <div className="links">
          {mode==='login'?<><button className="link" disabled={busy} onClick={()=>go('register')}>注册账号</button><button className="link" disabled={busy} onClick={()=>go('forgot')}>忘记密码？</button></>:<button className="link" disabled={busy} onClick={()=>go('login')}>返回登录</button>}
          {coded && <button className="link" disabled={busy} onClick={()=>run(async()=>{
            const {error}=await (mode==='reset'?sendReset():auth.emailOtp.sendVerificationOtp({email,type:'email-verification'}));
            notice(error?'暂时无法发送，请稍后再试。':'请查收验证码。');
          })}>重新发送</button>}
        </div></>}
      <div role="status">{msg}</div>
    </div></section>
  </main>
}

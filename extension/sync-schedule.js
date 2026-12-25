const hour=3600000;
export function scheduleDue(plan,last,now){
  if(!plan||!Number.isFinite(plan.start))return null;
  const base=Math.min(now,Math.max(plan.start,Number(last)||0));
  if(plan.mode==='hours'&&Number.isInteger(plan.hours)&&plan.hours>=1&&plan.hours<=8760)
    return base+plan.hours*hour;
  if(plan.mode!=='daily'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(plan.time))return null;
  const [h,m]=plan.time.split(':').map(Number);
  const date=new Date(base);
  date.setHours(h,m,0,0);
  // Use the next local calendar day, including across DST changes.
  if(+date<=base){
    date.setDate(date.getDate()+1);
    date.setHours(h,m,0,0);
  }
  return +date;
}
export function scheduleLabel(plan){
  if(plan?.mode==='daily')return '每天 '+plan.time;
  if(plan?.mode==='hours')return '每 '+plan.hours+' 小时';
  return '定时同步已关闭';
}

export function setupSchedule(store,changed,report){
  const byId=id=>document.getElementById(id);
  const mode=byId('syncFrequency'),hours=byId('syncHours'),time=byId('syncTime');
  const form=byId('syncSchedule'),save=byId('scheduleSave'),status=byId('scheduleStatus');
  const presets=[1,2,4,6,12,24];
  let dirty=false,shown;
  function fields(){
    hours.disabled=hours.parentElement.hidden=mode.value!=='custom';
    time.disabled=time.parentElement.hidden=mode.value!=='daily';
    save.disabled=!dirty;
  }
  form.oninput=()=>{dirty=true;fields()};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!dirty||save.disabled)return;
    const value=mode.value;
    const plan={start:Date.now(),mode:value==='off'||value==='daily'?value:'hours',
      hours:presets.includes(+value)?+value:hours.valueAsNumber,time:time.value};
    save.disabled=mode.disabled=hours.disabled=time.disabled=true;
    try{
      await store.put('syncSchedule',plan);
      dirty=false;
      changed();
    }catch(error){report(error)}
    finally{mode.disabled=false;fields()}
  };
  return (plan,due,paused,available)=>{
    if(!dirty&&shown!==JSON.stringify(plan||null)){
      shown=JSON.stringify(plan||null);
      const n=plan?.hours||2;
      mode.value=plan?.mode==='hours'?(presets.includes(n)?String(n):'custom'):plan?.mode||'off';
      hours.value=n;
      time.value=plan?.time||'09:00';
      fields();
    }
    const label=scheduleLabel(plan);
    byId('sync').dataset.schedule=label;
    byId('scheduleBadge').textContent=label;
    status.textContent=due===null?'定时同步已关闭，仍可一键同步。':
      label+' · '+(paused?'请重新登录':!available?'请先开启同步位置':!navigator.onLine?'等待联网':
        due<=Date.now()?'已到同步时间':'下次 '+new Date(due).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}));
    document.dispatchEvent(new Event('clip-progress'));
  };
}

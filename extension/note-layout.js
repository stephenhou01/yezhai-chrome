// Older notes sort by their last edit until a position is assigned.
export const position=n=>n.position??-n.time;
export const compareNotes=(a,b)=>Number(b.pinned)-Number(a.pinned)||
  position(a)-position(b)||a.id.localeCompare(b.id);

// Position within the entire pin group, including notes hidden by a folder or search.
// Usually only the dragged note needs a revision. Re-space when a gap is exhausted.
export function reorder(entries,source,target,after){
  if(source.id===target.id||source.pinned!==target.pinned)return [];
  const group=entries.filter(n=>n.pinned===source.pinned).sort(compareNotes);
  const from=group.indexOf(source);
  group.splice(from,1);
  const index=group.indexOf(target)+Number(after);
  if(index===from)return [];
  const lo=index>0?position(group[index-1]):position(target)-2048;
  const hi=index<group.length?position(group[index]):position(target)+2048;
  const value=Math.floor(lo+(hi-lo)/2);
  if(Number.isSafeInteger(value)&&lo<value&&value<hi)return [{...source,position:value}];
  group.splice(index,0,source);
  return group.map((n,i)=>({...n,position:i*1024}));
}

export function setupDivider(notes,width){
  const split=document.getElementById('noteSplit'),bar=document.getElementById('noteDivider');
  let start,actual,max;
  function resize(){
    const size=split.clientWidth;
    if(!size)return;
    max=Math.max(110,Math.min(size-185,Math.floor(size*.68)));
    actual=Math.min(max,Math.max(110,width??Math.max(135,Math.min(235,Math.round(size*.34)))));
    split.style.setProperty('--nav-width',actual+'px');
    bar.setAttribute('aria-valuemin','110');
    bar.setAttribute('aria-valuemax',max);
    bar.setAttribute('aria-valuenow',actual);
  }
  const store=()=>notes.put('navWidth',width).catch(()=>{bar.title='未能保存导航栏宽度'});
  if(width)split.style.setProperty('--nav-width',width+'px');
  new ResizeObserver(resize).observe(split);
  bar.onpointerdown=e=>{
    if(e.button!==0)return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    start={x:e.clientX,width:actual};
  };
  bar.onpointermove=e=>{
    if(!start||!bar.hasPointerCapture(e.pointerId))return;
    width=Math.max(110,Math.min(max,Math.round(start.width+e.clientX-start.x)));
    resize();
  };
  bar.onlostpointercapture=()=>{start=null;store()};
  bar.ondblclick=()=>{width=null;resize();store()};
  bar.onkeydown=e=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();
    width=e.key==='Home'?110:e.key==='End'?max:actual+(e.key==='ArrowRight'?10:-10);
    resize();width=actual;store();
  };
}

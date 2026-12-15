import {generation,validModel} from './shared/ai.js';
import {cleanNote} from './shared/note-data.js';
export function noteBatch(items,max=20){
  check(Array.isArray(items) && items.length>0 && items.length<=max);
  let notes;
  try{notes=items.map(cleanNote)}catch{throw new BadInput()}
  check(new Set(notes.map(n=>n.id)).size===notes.length);
  return notes;
}
export class BadInput extends Error {}
export function check(ok) { if (!ok) throw new BadInput(); }
export const secret = s => typeof s==='string' && /^[a-zA-Z0-9_-]{43}$/.test(s);
export const uuid = s => typeof s==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);

export function batch(items) {
  check(Array.isArray(items) && items.length && items.length<=20);
  const ids = new Set();
  return items.map(item=>{
    check(item && uuid(item.id) && !ids.has(item.id));
    const {id,time,question,answer,title,url,quote,model} = item;
    ids.add(id);
    if(item.deleted===true) return {id,deleted:true};
    check(Number.isSafeInteger(time) && time>=0 && time<=8640000000000000);
    check(typeof question==='string' && typeof answer==='string');
    check([title,url,quote,model].every(v=>v===undefined || typeof v==='string'));
    if(url) {
      check(URL.canParse(url));
      const u = new URL(url);
      check(/^https?:$/.test(u.protocol) && !u.username && !u.password);
    }
    const body={time,question,answer,title,url,quote,model};
    check(Buffer.byteLength(JSON.stringify(body))<=320000 && !Object.values(body).some(s=>typeof s==='string' && s.includes('\0')));
    return {id,body,deleted:false};
  });
}

export function outputOptions(input){
  try{return generation(input)}catch{throw new BadInput()}
}
export function preferences(input) {
  check(input && ['prefer','bailian','openai'].includes(input.policy));
  const {policy,bailianModel,openaiModel}=input;
  check([bailianModel,openaiModel].every(v=>typeof v==='string' && /^[\w.:/-]{1,128}$/.test(v) && !v.startsWith('sk-') && !v.includes('..')));
  check(validModel(openaiModel));
  return {policy,bailianModel,openaiModel,...outputOptions(input)};
}

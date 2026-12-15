import {baseModel} from './ai.js';

// USD per million tokens: input, cached input, output. Standard rates from
// https://developers.openai.com/api/docs/pricing and individual model pages.
const rates=new Map([
  ['gpt-5.4',[2.5,0.25,15]],['gpt-5.4-mini',[0.75,0.075,4.5]],['gpt-5.4-nano',[0.20,0.02,1.25]],
  ['gpt-5.5',[5,0.50,30]],['gpt-5.2',[1.75,0.175,14]],
  ['gpt-6.3-astra',[8,0.4,40]],['gpt-6.2-sol',[2,0.1,10]],['gpt-6.1-terra',[1,0.05,5]],['gpt-6-luna',[0.10,0.01,0.50]]
]);
export const presets=[...rates.keys()];
export function estimate(model,{input,output,cached=0}){
  const id=baseModel(model);
  if(!rates.has(id)|| (id.startsWith('gpt-6') && input>128000))return null;
  const [normal,discount,generated]=rates.get(id);
  const long=['gpt-5.4','gpt-5.5'].includes(id)&&input>272000;
  return (((input-cached)*normal+cached*discount)*(long?2:1)+output*generated*(long?1.5:1))/1e6;
}
export function usageLabel(model,usage){
  if(!usage)return '接口未返回用量';
  const {input,output,cached,reasoning}=usage;
  const cost=estimate(model,usage);
  const money=cost===null?'暂无价格':cost>0&&cost<0.000001?'低于 $0.000001':'约 $'+cost.toFixed(6);
  return '输入 '+input+(cached?'（缓存 '+cached+'）':'')+' · 输出 '+output+
    (reasoning?'（含推理 '+reasoning+'）':'')+' · 共 '+(input+output)+' Token · '+money;
}

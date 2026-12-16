import test from 'node:test';
import assert from 'node:assert/strict';
import {ask,defaults,modelPrefs,listModels,AnswerConnectionError} from '../extension/ai.js';
import {estimate} from '../extension/usage.js';

const config={...defaults,openaiKey:'sk-unit',maxOutputTokens:512,reasoningEffort:'low'};
const request={provider:'openai',question:'摘要',history:[],config,onText(){}};
test('a dropped stream keeps text separate from diagnostics and never resubmits',async t=>{
  let starts=0,partial='';
  t.mock.method(globalThis,'fetch',async()=>{
    starts++;
    return new Response(new ReadableStream({
      start(controller){
        controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"前半段"}\n\n'));
        setTimeout(()=>controller.error(new TypeError('private detail')),10);
      }
    }));
  });
  await assert.rejects(ask({...request,onText:text=>partial=text}),e=>
    e instanceof AnswerConnectionError && /接收回答时中断/.test(e.message) && !e.message.includes('private'));
  assert.equal(partial,'前半段');
  assert.equal(starts,1);
});
test('OpenAI list uses the selected key, returns model ids only and deduplicates',async t=>{
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,'https://api.openai.com/v1/models');
    assert.equal(opts.headers.Authorization,'Bearer sk-unit');
    return Response.json({data:[{id:'gpt-5.4'},{id:'gpt-5.4'},{id:'sk-unit'},null,{id:'ft:gpt-demo:org:id'}]});
  });
  assert.deepEqual(await listModels(config),['ft:gpt-demo:org:id','gpt-5.4']);
});
test('budget, effort, truncated answer, reasoning-only response and cached token pricing',async t=>{
  let body,info,partial='部分内容';
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    body=JSON.parse(opts.body);
    const frames=[{type:'response.output_text.delta',delta:partial},{type:'response.incomplete',response:{
      incomplete_details:{reason:'max_output_tokens'},usage:{input_tokens:100,output_tokens:512,
        input_tokens_details:{cached_tokens:40},output_tokens_details:{reasoning_tokens:500}}}}];
    return new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join(''));
  });
  const run=()=>ask({...request,onInfo:value=>{info=value}});
  assert.equal(await run(),partial);
  assert.equal(body.max_output_tokens,512);
  assert.equal(body.reasoning.effort,'low');
  assert.equal(info.limited,true);
  assert.deepEqual(info.usage,{input:100,output:512,cached:40,reasoning:500});
  assert.equal(estimate('gpt-5.4-2026-03-05',info.usage),(60*2.5+40*0.25+512*15)/1e6);
  assert.equal(estimate('unknown',info.usage),null);
  partial='';
  assert.equal(await run(),'');
  assert(info.limited);
});
test('preferences whitelist and generation validation',()=>{
  assert.deepEqual(modelPrefs(config),{...defaults,maxOutputTokens:512,reasoningEffort:'low'});
  for(const maxOutputTokens of [0,-1,1.5,128001,null,'16'])assert.throws(()=>modelPrefs({...config,maxOutputTokens}));
  assert.throws(()=>modelPrefs({...config,openaiModel:'other'}));
  assert.equal(modelPrefs({...defaults,openaiModel:'other'}).reasoningEffort,'auto');
});

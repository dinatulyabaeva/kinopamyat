import {OpenRouterError} from './openrouter.mjs';
import {YandexPlannerError} from './yandex.mjs';
import {instruction,planFromClass,classMap,demonstrations} from './common.mjs';
const json=(obj,status=200)=>Response.json(obj,{status,headers:{'Cache-Control':'no-store'}});
export async function modelRoutes(request, env={}, localPlanner=null){
  const path=new URL(request.url).pathname;
  if(!['/api/model','/api/model/connection','/api/plan'].includes(path))return null;
  // Server planner is explicitly enabled by the host operator. Only a fixed, short
  // classification request can reach it; callers cannot supply a model URL or prompt.
  const remote=!env.YANDEX_BILLING && env.LLM_ENABLED==='1' && !!(env.LLM_BASE_URL && env.LLM_MODEL);
  if(path==='/api/model'){
    if(request.method!=='GET')return json({error:'Метод не поддерживается.'},405);
    return json({serverAvailable:!!localPlanner || remote,serverModel:localPlanner?.model || (remote?env.LLM_MODEL:null),
      ...(localPlanner?.checkConnection ? {canCheckConnection:true} : {})});
  }
  if(path==='/api/model/connection'){
    if(request.method!=='GET')return json({error:'Нужен GET.'},405);
    if(!localPlanner?.checkConnection)return json({error:'Проверка доступна на сервере с подключением к AI Studio.'},404);
    try{return json(await localPlanner.checkConnection());}
    catch(error){
      if(error instanceof YandexPlannerError)return json({ok:false,error:error.message,code:error.code},error.status);
      return json({ok:false,error:'Не удалось проверить подключение к AI Studio.'},502);
    }
  }
  if(request.method!=='POST')return json({error:'Нужен POST.'},405);
  const origin=request.headers.get('origin');
  if(origin && origin!==new URL(request.url).origin)return json({error:'Запросы разрешены с этого сайта.'},403);
  if(!localPlanner && !remote)return json({error:'Серверный провайдер не настроен.'},503);
  let input;try{const raw=await request.text();if(raw.length>3500)return json({error:'Слишком длинный запрос.'},413);input=JSON.parse(raw)}catch{return json({error:'Неверный JSON.'},400)}
  if(typeof input?.message!=='string'||!input.message.trim()||input.message.length>1200)return json({error:'Ожидается запрос длиной 1–1200 символов.'},400);
  try{
    if(localPlanner){
      const turn=input.previous?.turn ?? 0;
      if(!Number.isInteger(turn)||turn<0||turn>100)return json({error:'Некорректный номер реплики.'},400);
      return json(await localPlanner({message:input.message,previous:{turn},signal:request.signal}));
    }
    const response=await fetch(env.LLM_BASE_URL.replace(/\/$/,'')+'/chat/completions',{
      method:'POST',headers:{'content-type':'application/json',...(env.LLM_API_KEY?{authorization:'Bearer '+env.LLM_API_KEY}:{})},
      body:JSON.stringify({model:env.LLM_MODEL,temperature:0,max_tokens:3,messages:[{role:'system',content:instruction},...demonstrations.flatMap(([t,l])=>[{role:'user',content:t},{role:'assistant',content:l}]),{role:'user',content:input.message}]}),
      signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw Error('upstream');
    const body=await response.json();
    const label=String(body.choices?.[0]?.message?.content??'').trim();
    if(!Object.hasOwn(classMap,label))throw Error('invalid format');
    return json(planFromClass(classMap[label],{model:env.LLM_MODEL,input_tokens:body.usage?.prompt_tokens??null,output_tokens:body.usage?.completion_tokens??null},env.LLM_MODEL));
  }catch(error){
    if (error instanceof YandexPlannerError || error instanceof OpenRouterError) {
      const detail = {error:error.message, code:error.code};
      if (error instanceof YandexPlannerError && error.code === 'invalid_reply' && error.usage) {
        detail.usage = {input_tokens:error.usage.input_tokens, output_tokens:error.usage.output_tokens};
      }
      return json(detail, error.status);
    }
    return json({error:'Модель не смогла обработать запрос. Повторите попытку или выберите другой режим.'},502)}
}

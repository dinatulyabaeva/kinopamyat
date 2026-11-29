import {classMap, demonstrations, instruction, planFromClass} from './common.mjs';

const PASSWORD_COOKIE = '__Host-kinopamyat-openrouter';
const FLOW_COOKIE = '__Host-kinopamyat-pkce';
const FLOW_SECONDS = 600;
const SESSION_SECONDS = 86400;
const BASE = '/api/openrouter/';
const API = 'https://openrouter.ai/api/v1';
const MODELS = [
  {id:'google/gemma-4-31b-it:free', label:'Gemma 4 31B IT · бесплатно'},
  {id:'openrouter/free', label:'Автовыбор бесплатной модели'}
];
const DEFAULT_MODEL = MODELS[0].id;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const headers = {'cache-control':'no-store', 'referrer-policy':'no-referrer', 'x-content-type-options':'nosniff'};
const json = (data, status=200) => Response.json(data, {status, headers});

export class OpenRouterError extends Error {
  constructor(code, status, message) { super(message); this.name='OpenRouterError'; this.code=code; this.status=status; }
}

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
function decode(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw Error('invalid encoding');
  return Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')), char=>char.charCodeAt(0));
}
function secretConfigured(secret) {
  return typeof secret==='string' && /^[A-Za-z0-9_-]{43,128}$/.test(secret);
}
async function cipher(secret) {
  const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(secret));
  return crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt','decrypt']);
}
function encryption(iv, origin, name) {
  return {name:'AES-GCM',iv,additionalData:encoder.encode('kinopamyat/v1 '+origin+' '+name)};
}
async function seal(payload, env, origin, name) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt(encryption(iv,origin,name),await cipher(env.OPENROUTER_SESSION_SECRET),encoder.encode(JSON.stringify(payload)));
  return encode(iv)+'.'+encode(new Uint8Array(encrypted));
}
async function unseal(request, env, name) {
  if (!secretConfigured(env.OPENROUTER_SESSION_SECRET)) return null;
  const matches=(request.headers.get('cookie')||'').split(';').map(part=>part.trim()).filter(part=>part.startsWith(name+'='));
  if (matches.length!==1) return null;
  try {
    const parts=matches[0].slice(name.length+1).split('.');
    if(parts.length!==2 || parts[1].length>3800) return null;
    const iv=decode(parts[0]);
    if(iv.length!==12) return null;
    const plaintext=await crypto.subtle.decrypt(encryption(iv,new URL(request.url).origin,name),
      await cipher(env.OPENROUTER_SESSION_SECRET),decode(parts[1]));
    const value=JSON.parse(decoder.decode(plaintext));
    return Number.isSafeInteger(value?.exp) && value.exp>Date.now() ? value : null;
  } catch { return null; }
}
function setCookie(response,name,value,maxAge) {
  response.headers.append('set-cookie', name+'='+value+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+maxAge);
}
async function saveSession(response,request,env,session) {
  const age=Math.max(0,Math.ceil((session.exp-Date.now())/1000));
  setCookie(response,PASSWORD_COOKIE,await seal(session,env,new URL(request.url).origin,PASSWORD_COOKIE),age);
}
function redirect(location) {
  return new Response(null,{status:303,headers:{...headers,location:location.toString()}});
}
function knownModel(model) { return MODELS.some(item=>item.id===model); }
function apiKey(value) { return typeof value==='string' && /^\S{10,512}$/.test(value) && !/[\x00-\x20\x7f]/u.test(value); }
function sessionIsValid(session) { return !!session && knownModel(session.model) && apiKey(session.key); }

async function start(request, env) {
  const origin=new URL(request.url).origin;
  const verifier=encode(crypto.getRandomValues(new Uint8Array(48)));
  const state=encode(crypto.getRandomValues(new Uint8Array(24)));
  const challenge=encode(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(verifier))));
  const authorize=new URL('https://openrouter.ai/auth');
  authorize.search=new URLSearchParams({callback_url:origin+BASE+'callback',code_challenge:challenge,
    code_challenge_method:'S256',state,expiration:'1-day',limit:'0.01'}).toString();
  const response=redirect(authorize);
  const flow={verifier,state,exp:Date.now()+FLOW_SECONDS*1000};
  setCookie(response,FLOW_COOKIE,await seal(flow,env,origin,FLOW_COOKIE),FLOW_SECONDS);
  return response;
}
async function callback(request, env, fetchImpl) {
  const url=new URL(request.url);
  const finish=status=>{
    const response=redirect(new URL('/?openrouter='+status,url.origin));
    setCookie(response,FLOW_COOKIE,'',0);
    return response;
  };
  const code=url.searchParams.get('code');
  if (!code && url.searchParams.has('error')) return finish('cancelled');
  const flow=await unseal(request,env,FLOW_COOKIE);
  if (!code || code.length>1500 || !flow?.verifier || !flow.state || url.searchParams.get('state')!==flow.state)
    return finish('expired');
  try {
    const exchange=await fetchImpl(API+'/auth/keys',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({code,code_verifier:flow.verifier,code_challenge_method:'S256'}),signal:AbortSignal.timeout(15000)});
    if (!exchange.ok) return finish('failed');
    const {key}=await exchange.json();
    if (!apiKey(key)) return finish('failed');
    const response=finish('connected');
    await saveSession(response,request,env,{key,model:DEFAULT_MODEL,exp:Date.now()+SESSION_SECONDS*1000});
    return response;
  } catch { return finish('failed'); }
}

export async function openRouterRoutes(request, env={}, {fetchImpl=fetch}={}) {
  const url=new URL(request.url);
  if (!url.pathname.startsWith(BASE)) return null;
  const route=url.pathname.slice(BASE.length);
  if (!['start','status','callback','model','disconnect'].includes(route)) return json({error:'Маршрут не найден.'},404);
  const write=['start','model','disconnect'].includes(route);
  if(request.method!==(write?'POST':'GET')) return json({error:'Метод не поддерживается.'},405);
  if(write && request.headers.get('origin')!==url.origin) return json({error:'Откройте подключение из Кинопамяти.'},403);
  const available=url.protocol==='https:' && secretConfigured(env.OPENROUTER_SESSION_SECRET);
  if(route==='status'){
    const session=available?await unseal(request,env,PASSWORD_COOKIE):null;
    return json({available,connected:sessionIsValid(session),model:sessionIsValid(session)?session.model:DEFAULT_MODEL,models:MODELS});
  }
  if(!available)return json({error:'Подключение OpenRouter недоступно в этом размещении.'},503);
  if(route==='start')return start(request,env);
  if(route==='callback')return callback(request,env,fetchImpl);
  if(route==='disconnect'){
    const response=json({ok:true});
    setCookie(response,PASSWORD_COOKIE,'',0); setCookie(response,FLOW_COOKIE,'',0);
    return response;
  }
  const session=await unseal(request,env,PASSWORD_COOKIE);
  if(!sessionIsValid(session))return json({error:'Войдите через OpenRouter.'},401);
  let model;
  try {
    if(Number(request.headers.get('content-length')||0)>256) throw Error();
    const raw=await request.text();
    if(raw.length>256) throw Error();
    model=JSON.parse(raw)?.model;
  } catch { return json({error:'Проверьте выбранную модель.'},400); }
  if(!knownModel(model))return json({error:'Выберите бесплатную модель из списка.'},400);
  const response=json({ok:true,model});
  await saveSession(response,request,env,{...session,model});
  return response;
}

function providerFailure(status){
  if(status===401 || status===403)return new OpenRouterError('openrouter_auth',401,'OpenRouter отклонил доступ. Переподключите аккаунт или проверьте настройки конфиденциальности провайдеров в OpenRouter.');
  if(status===429)return new OpenRouterError('openrouter_limit',429,'Достигнут лимит бесплатных запросов OpenRouter. Попробуйте позже.');
  if(status===402)return new OpenRouterError('openrouter_credit',402,'OpenRouter ограничил доступ этого аккаунта. Проверьте его состояние в OpenRouter.');
  if([404,502,503].includes(status))return new OpenRouterError('openrouter_unavailable',503,'Бесплатный провайдер сейчас недоступен. Выберите другой бесплатный вариант или повторите позже.');
  return new OpenRouterError('openrouter_response',502,'OpenRouter не смог обработать запрос.');
}
export async function getOpenRouterPlanner(request, env={}, {fetchImpl=fetch}={}) {
  if (new URL(request.url).protocol!=='https:') return null;
  const session=await unseal(request,env,PASSWORD_COOKIE);
  if(!sessionIsValid(session))return null;
  const planner=async ({message,signal})=>{
    if(typeof message!=='string'||!message.trim()||message.length>1500)
      throw new OpenRouterError('openrouter_input',400,'Введите запрос длиной от 1 до 1500 символов.');
    try {
      const deadline=AbortSignal.timeout(30000);
      const cancellation=signal?AbortSignal.any([deadline,signal]):deadline;
      const response=await fetchImpl(API+'/chat/completions',{method:'POST',redirect:'error',signal:cancellation,
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.key},
        body:JSON.stringify({model:session.model,provider:{max_price:{prompt:0,completion:0,request:0}},
          temperature:0,max_tokens:128,reasoning:{enabled:false},messages:[{role:'system',content:instruction},
            ...demonstrations.flatMap(([text,label])=>[{role:'user',content:text},{role:'assistant',content:label}]),
            {role:'user',content:message}]})});
      if(!response.ok)throw providerFailure(response.status);
      const body=await response.json();
      const label=String(body?.choices?.[0]?.message?.content||'').trim().toLowerCase();
      if(!Object.hasOwn(classMap,label))throw new OpenRouterError('openrouter_output',502,'Модель OpenRouter вернула неожиданный ответ. Повторите поиск или смените модель.');
      const model=typeof body.model==='string' && body.model.length<=160 ? body.model:session.model;
      const count=value=>Number.isSafeInteger(value) && value>=0?value:null;
      return {...planFromClass(classMap[label],{model,input_tokens:count(body.usage?.prompt_tokens),output_tokens:count(body.usage?.completion_tokens)},model),decision:classMap[label]};
    }catch(error){
      if(error instanceof OpenRouterError) throw error;
      if(signal?.aborted) throw signal.reason;
      if(error?.name==='TimeoutError')throw new OpenRouterError('openrouter_timeout',504,'Время ожидания ответа OpenRouter истекло.');
      throw new OpenRouterError('openrouter_network',502,'Не удалось связаться с OpenRouter. Попробуйте ещё раз.');
    }
  };
  planner.model=session.model;
  return planner;
}

import {MODEL_ID} from './common.mjs';
let browserWorker, ready, nextId=0;
const pending=new Map();
const downloadLabel='около 520 МБ весов и словаря, плюс среда вычислений';
async function readServerJson(response) {
  let body;
  try { body = await response.json(); } catch (error) {
    if (error.name === 'AbortError') throw error;
    // Hosting and sign-in errors can return text or HTML.
  }
  if (!response.ok) {
    if (typeof body?.error === 'string' && body.error.trim()) {
      const error = new Error(body.error);
      if (typeof body.code === 'string') error.code = body.code;
      if (error.code === 'invalid_reply' && body.usage) {
        error.usage = {input_tokens:body.usage.input_tokens, output_tokens:body.usage.output_tokens};
      }
      throw error;
    }
    if (response.status === 401) throw Error('Для доступа требуется вход. Обновите страницу и войдите с учётными данными сервиса.');
    throw Error('Сервис вернул HTTP ' + response.status + '. Повторите попытку.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Error('Сервис вернул нечитаемый ответ. Обновите страницу и повторите попытку.');
  }
  return body;
}

export async function getModelInfo(){
  const info = await readServerJson(await fetch('/api/model', {cache:'no-store'}));
  if (typeof info.serverAvailable !== 'boolean') throw Error('Сервис не сообщил статус серверной модели.');
  return {...info,browserModel:MODEL_ID,downloadLabel};
}
function resetWorker(reason){
  browserWorker?.terminate(); browserWorker=null; ready=null;
  for(const req of pending.values())req.reject(reason);pending.clear();
}
function rpc(op,data,onProgress,signal){
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const id=++nextId;
    const abort=()=>resetWorker(new Error('Загрузка или расчёт отменены.'));
    const cleanup=()=>signal?.removeEventListener('abort',abort);
    pending.set(id,{resolve:x=>{cleanup();resolve(x)},reject:e=>{cleanup();reject(e)},onProgress});
    signal?.addEventListener('abort',abort,{once:true});
    browserWorker.postMessage({id,op,...data});
  });
}
export async function getPlanner({provider='browser',onProgress,signal}={}){
  if(provider==='server')return async ({message,previous,signal:turnSignal})=>{
    const res=await fetch('/api/plan',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({message,previous:{turn:previous?.turn??0}}),signal:turnSignal});
    return readServerJson(res);
  };
  if(!ready){
    browserWorker=new Worker(new URL('./browser-worker.mjs',import.meta.url),{type:'module'});
    browserWorker.onmessage=({data})=>{
      const r=pending.get(data.id);if(!r)return;
      if(data.progress){r.onProgress?.(data.progress);return;}
      pending.delete(data.id);data.error?r.reject(new Error(data.error)):r.resolve(data.value);
    };
    browserWorker.onerror=()=>resetWorker(new Error('Браузер не смог запустить модель. Проверьте сеть и доступную память.'));
    ready=rpc('init',{},onProgress,signal).catch(e=>{resetWorker(e);throw e;});
  }
  await ready;
  return ({message,signal:turnSignal})=>rpc('infer',{message},null,turnSignal);
}

import {MODEL_ID} from './common.mjs';
let browserWorker, ready, nextId=0;
const pending=new Map();
const downloadLabel='около 520 МБ весов и словаря, плюс среда вычислений';
export async function getModelInfo(){
  let info={};
  try{const res=await fetch('/api/model'); if(res.ok)info=await res.json()}catch{}
  return {...info,serverAvailable:!!info.serverAvailable,browserModel:MODEL_ID,downloadLabel};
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
    const body=await res.json();
    if(!res.ok)throw Error(body.error||'Серверная модель недоступна.');
    return body;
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

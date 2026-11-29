import {createCatalog} from './catalog.mjs';
const LEGACY=['2025-11-25','2025-06-18','2025-03-26'];
const MODERN='2026-07-28';
const info={name:'kinopoisk-synthetic-catalog',version:'1.0.0'};
const filtersSchema={type:'object',additionalProperties:false,properties:{
  kind:{enum:['film','series',null]},genres:{type:'array',items:{type:'string'},maxItems:12},excludeGenres:{type:'array',items:{type:'string'},maxItems:12},
  yearMin:{type:['integer','null'],minimum:1800,maximum:2199},yearMax:{type:['integer','null'],minimum:1800,maximum:2199}
}};
const toolList=[
  {name:'search_catalog',description:'Поиск BM25 и строгие фильтры по вымышленному каталогу. Возвращает ранжированные ID и оценки.',inputSchema:{type:'object',additionalProperties:false,required:['query'],properties:{query:{type:'string',maxLength:1500},filters:filtersSchema,limit:{type:'integer',minimum:1,maximum:20}}}},
  {name:'get_cards',description:'Загрузить подтвержденные поля карточек по ID из выдачи.',inputSchema:{type:'object',additionalProperties:false,required:['ids'],properties:{ids:{type:'array',items:{type:'string',maxLength:100},minItems:1,maxItems:20}}}}
];
function json(body,status=200){return Response.json(body,{status,headers:{'cache-control':'no-store'}});}
function error(id,code,message,status=200){return json({jsonrpc:'2.0',id,error:{code,message}},status);}
function assertArgs(args,keys){
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!keys.includes(k)))throw Error('Некорректные параметры инструмента');
}
export function createMcpHandler(cards){
  const catalog=createCatalog(cards);
  return async function handle(request){
    if(request.method!=='POST')return new Response(null,{status:405,headers:{allow:'POST'}});
    const origin=request.headers.get('origin');
    if(origin&&origin!==new URL(request.url).origin)return error(null,-32000,'Источник запроса не разрешён',403);
    const accept=request.headers.get('accept')||'';
    if(accept&&!accept.includes('*/*')&&!accept.includes('application/json'))return error(null,-32000,'Требуется application/json',406);
    if(!(request.headers.get('content-type')||'').toLowerCase().startsWith('application/json'))return error(null,-32700,'Требуется JSON',415);
    const declared=request.headers.get('mcp-protocol-version');
    if(declared&&![MODERN,...LEGACY].includes(declared))return error(null,-32600,'Unsupported protocol version',400);
    const txt=await request.text();
    if(txt.length>32_768)return error(null,-32600,'Превышен лимит размера',413);
    let msg;
    try{msg=JSON.parse(txt);}catch{return error(null,-32700,'Не удалось прочитать JSON',400);}
    if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||Array.isArray(msg))return error(null,-32600,'Некорректный JSON-RPC запрос',400);
    const {id,method,params={}}=msg;
    if(id===undefined)return new Response(null,{status:202});
    if(!['number','string'].includes(typeof id))return error(null,-32600,'Требуется ID запроса',400);
    let result;
    if(method==='server/discover')result={supportedVersions:[MODERN,...LEGACY],capabilities:{tools:{}},serverInfo:info};
    else if(method==='initialize')result={protocolVersion:LEGACY.includes(params?.protocolVersion)?params.protocolVersion:LEGACY[0],capabilities:{tools:{}},serverInfo:info};
    else if(method==='ping')result={};
    else if(method==='tools/list')result={tools:toolList};
    else if(method==='tools/call'){
      const tool=params?.name,args=params?.arguments??{};
      if(!toolList.some(x=>x.name===tool))return error(id,-32602,'Неизвестный инструмент');
      try{
        let value;
        if(tool==='search_catalog'){
          assertArgs(args,['query','filters','limit']);
          if(typeof args.query!=='string'||args.query.length>1500)throw Error('Некорректный текст запроса');
          const limit=args.limit??10;
          if(!Number.isInteger(limit)||limit<1||limit>20)throw Error('limit должен быть от 1 до 20');
          value=catalog.search(args.query,args.filters,limit);
        }else{
          assertArgs(args,['ids']);
          if(!Array.isArray(args.ids)||args.ids.length<1||args.ids.length>20||args.ids.some(i=>typeof i!=='string'||!i||i.length>100))throw Error('Нужен список до 20 идентификаторов');
          value=catalog.get([...new Set(args.ids)]);
        }
        result={content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError:false};
      }catch(e){result={isError:true,content:[{type:'text',text:e.message}]};}
    }else return error(id,-32601,'Неизвестный метод');
    return json({jsonrpc:'2.0',id,result});
  };
}
export function createMcpClient(url,{fetchImpl=fetch,trace=[],signal}={}){
  let next=0,ready=false,protocol=LEGACY[0],sessionId;
  async function rpc(method,params={},notify=false){
    const id=notify?undefined:++next;
    const body={jsonrpc:'2.0',method,params,...(notify?{}:{id})};
    const headers={'Content-Type':'application/json','Accept':'application/json, text/event-stream'};
    if(method!=='initialize')headers['MCP-Protocol-Version']=protocol;
    if(sessionId)headers['Mcp-Session-Id']=sessionId;
    const start=performance.now();
    let step;
    try{
      const timeout=AbortSignal.timeout(10000);
      const s=signal?AbortSignal.any([signal,timeout]):timeout;
      const res=await fetchImpl(String(url),{method:'POST',headers,body:JSON.stringify(body),signal:s});
      if(!res.ok)throw Error('MCP: HTTP '+res.status);
      if(method==='initialize')sessionId=res.headers.get('mcp-session-id');
      if(notify){step={accepted:true};return;}
      const data=await res.json();
      if(data.jsonrpc!=='2.0'||data.id!==id||data.error||!Object.hasOwn(data,'result'))throw Error(data.error?.message??'Некорректный ответ MCP');
      if(data.result?.isError)throw Error(data.result.content?.[0]?.text??'Ошибка MCP-инструмента');
      step=data.result;
      return step;
    }catch(err){step={error:String(err.message??err)};throw err;}
    finally{trace.push({method,name:params.name??method,params,result:step,ms:Math.round((performance.now()-start)*100)/100});}
  }
  async function connect(){
    if(ready)return;
    const hello=await rpc('initialize',{protocolVersion:LEGACY[0],clientInfo:{name:'film-search-agent',version:'1.0.0'},capabilities:{}});
    if(!LEGACY.includes(hello.protocolVersion)||!hello.capabilities?.tools)throw Error('Сервер не поддерживает необходимый протокол или инструменты');
    protocol=hello.protocolVersion;
    await rpc('notifications/initialized',{},true);
    const {tools}=await rpc('tools/list');
    if(!toolList.every(t=>tools?.some(x=>x.name===t.name)))throw Error('Инструменты каталога недоступны');
    ready=true;
  }
  async function call(name,args){
    await connect();
    const r=await rpc('tools/call',{name,arguments:args});
    return r.structuredContent??JSON.parse(r.content.find(x=>x.type==='text').text);
  }
  return {call,connect};
}

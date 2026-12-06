import {createServer} from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {timingSafeEqual,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {makeRouter} from './site/router.mjs';
import {typeFor} from './scripts/paths.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const restricted=Boolean(process.env.DATA_CATALOG_PATH);
const alice=process.env.YANDEX_SUBSCRIPTION==='1';
const usage=process.env.YANDEX_BILLING==='usage' && !alice;
if(usage && !process.env.PRIVATE_ACCESS_PASSWORD)throw Error('Сервер с оплатой по потреблению требует PRIVATE_ACCESS_PASSWORD.');
if(restricted && !process.env.PRIVATE_ACCESS_PASSWORD)throw Error('Для частного каталога задайте пароль и используйте HTTPS.');
if(restricted && (alice || usage || process.env.LLM_ENABLED==='1') && process.env.PRIVATE_PROVIDER_APPROVED!=='1')throw Error('Внешняя модель для частного каталога требует отдельного согласования.');
const catalogBytes=await fs.readFile(process.env.DATA_CATALOG_PATH || path.join(root,'data/catalog.json'));
const catalog=JSON.parse(catalogBytes.toString('utf8'));
// Public Wikidata metadata is optional and never loaded into restricted course-data deployments.
let wikidataCatalog=[];
if(!restricted){try{wikidataCatalog=JSON.parse(await fs.readFile(path.join(root,'data/wikidata-catalog.json'),'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}}
const catalogHash=createHash('sha256').update(catalogBytes).digest('hex');
const digest=text=>createHash('sha256').update(text).digest();
function authorized(req){
  if(!restricted && !usage)return true;
  const value=req.headers.authorization || '';
  if(!value.startsWith('Basic '))return false;
  const decoded=Buffer.from(value.slice(6),'base64').toString('utf8');
  return timingSafeEqual(digest(decoded),digest('reviewer:'+process.env.PRIVATE_ACCESS_PASSWORD));
}
let planner=null;
if(alice){
  planner=(await import('./model/yandex-node.mjs')).createYandexPlannerFromEnv(process.env);
} else if(usage){
  planner=(await import('./model/yandex-node.mjs')).createNodeUsagePlanner(process.env);
} else if(process.env.QWEN_MODEL_DIR || process.env.QWEN_LOCAL==='1'){
  planner=await (await import('./model/node.mjs')).createNodePlanner();
}
async function read(pathname){
  if(pathname.includes('..')||pathname.includes('%')||pathname.includes('\\'))return;
  let file;
  if(pathname==='/api/source-tree.json')file=path.join(root,'.publish/tree.json');
  else if(pathname==='/brief.pdf')file=path.join(root,'docs/brief.pdf');
  else if(pathname==='/source.zip')file=path.join(root,'.publish/source.zip');
  else if(pathname.startsWith('/repo.git/'))file=path.join(root,'.publish',pathname);
  else if(pathname.startsWith('/files/'))file=path.join(root,'.publish/source',pathname.slice(7));
  else if(/^\/(ui|model|backend|site)\/[a-zA-Z0-9_./-]+$/.test(pathname)||['/evaluation/fresh/blind.json','/evaluation/report.json','/evaluation/v2/report.json','/evaluation/v2/report-v21.json'].includes(pathname))file=path.join(root,pathname);
  else return;
  try{return {bytes:await fs.readFile(file),type:pathname.startsWith('/files/')?'text/plain; charset=utf-8':typeFor(pathname)}}catch{return;}
}
const readPublicJson=async name=>JSON.parse(await fs.readFile(path.join(root,'data',name),'utf8'));
const [watchCatalog,watchOffers]=restricted?[[],[]]:await Promise.all(['watch-catalog.json','watch-offers.json'].map(readPublicJson));
let transport;
async function reachabilityFetch(url, options){
  transport ??= import('./model/yandex-transport.mjs').then(({createYandexFetch})=>createYandexFetch(process.env));
  return (await transport)(url,options);
}
const route=makeRouter({catalog,wikidataCatalog,read,localPlanner:planner,privateCatalog:restricted,watchCatalog,watchOffers,
  reachabilityFetch,reachabilitySource:process.env.RENDER==='true'?'render-node':'node'});
const cliArg=key=>process.argv.includes(key)?process.argv[process.argv.indexOf(key)+1]:undefined;
const port=Number(cliArg('--port')||process.env.PORT||3000);
const deployRevision=process.env.RENDER_GIT_COMMIT;
const server=createServer(async (incoming,out)=>{
  // Let the owner verify a public-source rollout without a model call or access to the catalog.
  if(!restricted && /^[a-f0-9]{40}$/.test(deployRevision??''))out.setHeader('X-Kinopamyat-Revision',deployRevision);
  try{
    // The subscription is owned by the developer. Keep the local session isolated,
    // including requests from other websites, HTTP forwarding and DNS rebinding.
    if(alice && (incoming.headers.host !== '127.0.0.1:'+server.address().port ||
       incoming.headers['x-forwarded-host'] || incoming.headers.forwarded ||
       (incoming.headers.origin && incoming.headers.origin !== 'http://127.0.0.1:'+server.address().port))){
      out.writeHead(403,{'cache-control':'no-store'}).end('Режим Алисы открывается на компьютере владельца.'); return;
    }
    if(!authorized(incoming)){out.writeHead(401,{'www-authenticate':'Basic realm="Private catalogue"','cache-control':'no-store'}).end('Требуется вход.');return;}
    if(restricted && incoming.method==='GET' && incoming.url==='/api/private-manifest'){
      out.writeHead(200,{'content-type':'application/json','cache-control':'private, no-store'}).end(JSON.stringify({catalog_sha256:catalogHash}));
      return;
    }
    // Only operator-configured public origin may replace the loopback host for checks.
    const forwardedHost=incoming.headers.host||'127.0.0.1';
    const scheme=incoming.headers['x-forwarded-proto']==='https'?'https':'http';
    const url=new URL(incoming.url,process.env.PUBLIC_ORIGIN||scheme+'://'+forwardedHost);
    const opts={method:incoming.method,headers:incoming.headers};
    if(!['GET','HEAD'].includes(incoming.method)){
      const chunks=[];let size=0;
      for await(const chunk of incoming){size+=chunk.length;if(size>65536){out.writeHead(413).end();return}chunks.push(chunk)}
      opts.body=Buffer.concat(chunks);
    }
    let res=await route(new Request(url,opts),process.env);
    if(restricted && url.pathname==='/api/model' && res.ok)res=Response.json({...await res.json(),browserAllowed:false});
    const headers=Object.fromEntries(res.headers);
    const cookies=res.headers.getSetCookie();
    if(cookies.length)headers['set-cookie']=cookies;
    if(restricted){
      headers['cache-control']='private, no-store';
      headers['content-security-policy']="default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; worker-src 'none'; object-src 'none'";
    }
    out.writeHead(res.status,headers);
    out.end(Buffer.from(await res.arrayBuffer()));
  }catch{out.writeHead(500).end('Ошибка обработки запроса.')}
});
server.listen(port,alice?'127.0.0.1':(cliArg('--host')||process.env.HOST||'0.0.0.0'),()=>console.log('Кинопамять · HTTP '+server.address().port));

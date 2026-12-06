import {createMcpHandler} from '../backend/mcp.mjs';
import {createYandexUsagePlannerFromEnv} from '../model/yandex.mjs';
import {openRouterRoutes,getOpenRouterPlanner} from '../model/openrouter.mjs';
import {modelRoutes} from '../model/server.mjs';
import {createAiStudioHealth} from './ai-studio-health.mjs';
import {aliceSetupPage} from './alice-setup.mjs';

export function makeRouter({catalog,wikidataCatalog=[],read,localPlanner=null,hostedIdentity=false,privateCatalog=false,watchCatalog=[],watchOffers=[],
  reachabilityFetch=fetch,reachabilitySource=hostedIdentity?'site-worker':'node'}){
  // One searchable index combines course fixtures, imported public metadata and real watch cards.
  const unifiedById=new Map();
  for(const card of [...catalog,...(privateCatalog?[]:wikidataCatalog),...(privateCatalog?[]:watchCatalog)])unifiedById.set(card.id,card);
  const unifiedCatalog=[...unifiedById.values()];
  const mcp=createMcpHandler(unifiedCatalog,privateCatalog?{}:{watchCatalog,watchOffers});
  const hostedPlanners=new WeakMap();
  const aiStudioHealth=createAiStudioHealth(reachabilitySource,reachabilityFetch);
  return async (req,env={})=>{
    const url=new URL(req.url);const path=url.pathname;
    if(hostedIdentity && (path==='/alice/setup' || path==='/alice/setup/'))return aliceSetupPage(req);
    if(path==='/health/ai-studio')return aiStudioHealth(req);
    if(path==='/api/mcp'||path==='/mcp')return mcp(req);
    if(['/openrouter','/openrouter/'].includes(path) && !privateCatalog){
      return Response.redirect(new URL('/?connect=openrouter',url),302);
    }
    const publicProviderAllowed=!privateCatalog && !localPlanner;
    if(path.startsWith('/api/openrouter/')){
      if(!publicProviderAllowed)return Response.json({error:'OpenRouter доступен для публичного учебного каталога.'},{status:404});
      const response=await openRouterRoutes(req,env);
      if(response)return response;
    }
    const modelRequest=['/api/model','/api/model/connection','/api/plan'].includes(path);
    const personalPlanner=publicProviderAllowed && modelRequest ? await getOpenRouterPlanner(req,env) : null;
    let planner=personalPlanner || localPlanner;
    if(!personalPlanner && hostedIdentity && env.YANDEX_BILLING==='usage' && modelRequest){
      const owner = env.YANDEX_OWNER_USER_ID?.trim();
      const userId = req.headers.get('oai-authenticated-user-id');
      const reviewers = (env.YANDEX_REVIEWER_USER_IDS ?? '').split(',').map(id => id.trim());
      if (owner && userId && (userId === owner || reviewers.includes(userId))) {
        try{
          if(!hostedPlanners.has(env))hostedPlanners.set(env,createYandexUsagePlannerFromEnv(env));
          planner=hostedPlanners.get(env);
        }catch{return Response.json({error:'Проверьте настройки серверного подключения AI Studio.'},{status:503})}
      }else if(path!=='/api/model'){
        return Response.json({error:'Для доступа к облачной модели требуется приглашение владельца.'},{status:403});
      }
    }
    const model=await modelRoutes(req,env,planner);
    if(model)return model;
    if(!['GET','HEAD'].includes(req.method))return new Response('Method not allowed',{status:405});
    if(path==='/health')return Response.json({status:'ok',...(hostedIdentity && !privateCatalog ? {aliceSetup:'/alice/setup'} : {}),catalog:privateCatalog?'private':'unified-public-v1',cards:unifiedCatalog.length,syntheticCards:catalog.length,wikidataCards:privateCatalog?0:wikidataCatalog.length,watchCards:privateCatalog?0:watchCatalog.length});
    const aliases={'/review':'/ui/review.html','/review/':'/ui/review.html','/':'/ui/index.html','/alice':'/ui/alice.html','/alice/':'/ui/alice.html','/source':'/site/source.html','/source/':'/site/source.html','/defense':'/site/defense.html','/defense/':'/site/defense.html','/repo.git':'/site/source.html','/repo.git/':'/site/source.html'};
    const file=await read(aliases[path]||path);
    if(!file)return new Response('Страница не найдена',{status:404,headers:{'content-type':'text/plain; charset=utf-8'}});
    const headers={'content-type':file.type,'cache-control':'no-cache','x-content-type-options':'nosniff','referrer-policy':'same-origin'};
    if(path==='/source.zip')headers['content-disposition']='attachment; filename="kinopamyat-source.zip"';
    return new Response(req.method==='HEAD'?null:file.bytes,{headers});
  };
}

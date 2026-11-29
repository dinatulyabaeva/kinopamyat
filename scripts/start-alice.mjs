// Starts a personal AI Studio development session on the subscription owner's computer.
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {runTurn} from '../backend/agent.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const folderPattern=/^[a-z0-9][a-z0-9-]{2,62}$/i;
function currentFolder(){
  try{return execFileSync('yc',['config','get','folder-id'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()}
  catch{return ''}
}
async function start(){
  if(process.env.DATA_CATALOG_PATH)throw Error('Команда запускает приёмку на вымышленном каталоге. Для рабочей выборки используйте закрытую инструкцию coursekit.');
  const suppliedToken=Boolean(process.env.YANDEX_IAM_TOKEN);
  if(!suppliedToken){
    try{execFileSync('yc',['version'],{stdio:'ignore'})}
    catch{throw Error('Установите Yandex Cloud CLI с https://yandex.cloud/ru/docs/cli/quickstart и повторите npm run alice. Ввод пароля и подтверждение входа проходят у Яндекса.')}
  }
  let folder=process.env.YANDEX_FOLDER_ID || currentFolder();
  if(!folder && !suppliedToken && process.stdin.isTTY){
    console.log('Откроется настройка Yandex Cloud. Выберите личный аккаунт и каталог облака с оплаченной подпиской.');
    execFileSync('yc',['init'],{stdio:'inherit'});
    folder=currentFolder();
  }
  if(!folderPattern.test(folder))throw Error('Укажите YANDEX_FOLDER_ID из облака с подпиской или выберите каталог в yc init.');
  const service=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:process.env.PORT||'0',HOST:'127.0.0.1',PUBLIC_ORIGIN:'',YANDEX_SUBSCRIPTION:'1',YANDEX_BILLING:'subscription',YANDEX_FOLDER_ID:folder,YANDEX_USE_CLI:suppliedToken?'0':'1'},stdio:['ignore','pipe','inherit']});
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>service.kill());
  process.on('exit',()=>service.kill());
  const reader=createInterface({input:service.stdout});
  let origin;
  for await(const line of reader){
    const port=/^Кинопамять · HTTP (\d+)$/.exec(line)?.[1];
    if(port){origin='http://127.0.0.1:'+port;break}
  }
  if(!origin)throw Error('Не удалось запустить личный сервер. Проверьте сообщение выше.');
  try{
    console.log('Проверяем один запрос к Alice AI Flash по подписке и два инструмента MCP…');
    const result=await runTurn({message:'Северный журнал',mode:'agent',mcpUrl:origin+'/api/mcp',
      planner:async({message,previous,signal})=>{
        const res=await fetch(origin+'/api/plan',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message,previous:{turn:previous?.turn||0}}),signal});
        const data=await res.json();
        if(!res.ok)throw Error(data.error);
        return data;
      }});
    const calls=result.trace.filter(event=>event.method==='tools/call').map(event=>event.name);
    if(result.status==='error')throw Error(result.message);
    if(result.metrics.model!=='aliceai-llm-flash' || !['search_catalog','get_cards'].every(tool=>calls.includes(tool)) ||
       !result.cards.some(card=>card.title==='Северный журнал'))throw Error('Проверка модели, вызовов MCP и заголовка карточки не прошла.');
    const at=new Date();
    const receiptDir=process.env.KINOPAMYAT_CHECKS_DIR
      ? path.resolve(process.env.KINOPAMYAT_CHECKS_DIR)
      : path.join(homedir(),'.kinopamyat','checks');
    const relative=path.relative(root,receiptDir);
    if(!relative || (relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative))) {
      throw Error('Папка подтверждений проверки должна находиться вне репозитория.');
    }
    await mkdir(receiptDir,{recursive:true,mode:0o700});
    const receipt=path.join(receiptDir,'alice-'+at.toISOString().replaceAll(':','-')+'.json');
    await writeFile(receipt,JSON.stringify({timestamp:at.toISOString(),dataset:'synthetic',model:result.metrics.model,
      endpoint:'apps.ai.api.cloud.yandex.net',metrics:result.metrics,tools:calls,titles:result.cards.map(c=>c.title)},null,2),{mode:0o600,flag:'wx'});
    console.log('Алиса ответила. MCP нашёл карточку «Северный журнал».\nОткройте '+origin+' в браузере на этом компьютере.\nРезультат проверки сохранён: '+receipt+'\nЧтобы завершить сеанс, нажмите Ctrl+C.');
  }catch(error){service.kill();throw error}
  await once(service,'exit');
}
start().catch(error=>{console.error(error.message);process.exitCode=1});

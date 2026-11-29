import {blankFilters, matches, normalize, validateFilters, words, tokens} from './catalog.mjs';
import {createMcpClient} from './mcp.mjs';

const GENRE_PATTERNS=[
  ['детектив','детектив'],['драма','драм'],['комедия','комеди'],['фантастика','фантаст'],['приключения','приключен'],
  ['триллер','триллер'],['мелодрама','мелодрам'],['семейный','семейн'],['документальный','документальн'],
  ['анимация','мультфильм|анимаци|мультсериал'],['фэнтези','фэнтези|фентези'],['ужасы','ужас|хоррор'],['исторический','историческ'],
  ['боевик','боевик'],['биография','биографическ|биографи'],['музыка','музыкальн'],['спорт','спортивн'],['военный','военн'],
  ['криминал','криминал'],['аниме','аниме'],['вестерн','вестерн'],['мюзикл','мюзикл']
];
const kinds = /(?:^|[^а-яё])(кинофильм[а-яё]*|фильм[а-яё]*|сериал[а-яё]*|кинокартин[а-яё]*|полнометраж[а-яё]*|многосерийн[а-яё]*)(?![а-яё])/giu;
const EMPTY_STATE=()=>({query:'',filters:blankFilters(),asked:false,turn:0});
function safeState(s){
  if(!s)return EMPTY_STATE();
  if(typeof s!=='object'||typeof s.query!=='string'||s.query.length>1500||!Number.isSafeInteger(s.turn)||s.turn<0||s.turn>100)throw Error('Сессия устарела. Начните новый поиск.');
  return {query:s.query,filters:validateFilters(s.filters),asked:s.asked===true,turn:s.turn};
}
function extractFilters(message,previous){
  // Treat words inside quotes as title text, including years and genre names.
  const quoted = [];
  const text=normalize(message).replace(/«([^»]{1,300})»|"([^"]{1,300})"/gu, (_, a, b) => {
    quoted.push(a ?? b);
    return ' ';
  });
  const f={...previous.filters,genres:[...previous.filters.genres],excludeGenres:[...previous.filters.excludeGenres]};
  let rest=text;
  let kindHits=[...text.matchAll(kinds)].map(m=>/сериал|многосерийн/.test(m[1])?'series':'film');
  if(kindHits.length&&new Set(kindHits).size===1)f.kind=kindHits[0];
  if(/не\s+(?:мини[- ]?)?сериал|без\s+сериал/.test(text))f.kind='film';
  if(/не\s+(?:кино)?фильм|без\s+фильм/.test(text))f.kind='series';
  if(/любо[йе]\s+(?:тип|формат)|формат\s+неважен|как\s+фильм[^.?!]{0,12}так\s+и\s+сериал/.test(text))f.kind=null;
  rest=rest.replace(kinds,' ');
  const yrs=[...text.matchAll(/(?:^|[^0-9])((?:18|19|20|21)\d{2})(?!\d)/g)].map(x=>+x[1]);
  if(yrs.length){
    let lo=null,hi=null;
    const expr=/(?<![\p{L}\p{N}])(?:(не\s+раньше|не\s+ранее|не\s+старше|не\s+позже|не\s+позднее|не\s+новее|позднее|позже|после|новее|раньше|ранее|старше|до|начиная\s+с|начиная\s+от|с|от|по|в)\s+)?((?:18|19|20|21)\d{2})(?!\d)(?:\s*[-–—]\s*((?:18|19|20|21)\d{2})(?!\d))?/gu;
    const interval=/(?<![\p{L}\p{N}])между\s+((?:18|19|20|21)\d{2})\s+и\s+((?:18|19|20|21)\d{2})(?!\d)/gu;
    const yearText=text.replace(interval,'$1–$2');
    rest=rest.replace(interval,'$1–$2');
    for(const m of yearText.matchAll(expr)){
      const y=Number(m[2]);
      const prefix=m[1]??'';
      if(m[3]){lo=y;hi=+m[3];}
      else if(['после','позже','позднее','новее'].includes(prefix))lo=y+1;
      else if(['начиная с','начиная от','не раньше','не ранее','не старше','с','от'].includes(prefix))lo=y;
      else if(['до','раньше','ранее','старше'].includes(prefix))hi=y-1;
      else if(['не позже','не позднее','не новее','по'].includes(prefix))hi=y;
      else if(/[-–]?\s*(?:х|е)(?:\s+год|\s|$)/u.test(yearText.slice(m.index+m[0].length,m.index+m[0].length+12)) && y%10===0){lo=y;hi=y+9;}
      else{lo=y;hi=y;}
    }
    if(previous.filters.yearMin!=null && previous.filters.yearMin===previous.filters.yearMax){
      // Replacing an exact date with a one-sided interval releases the old opposite bound.
      if(lo===null && hi!==null)f.yearMin=null;
      if(hi===null && lo!==null)f.yearMax=null;
    }
    if(lo!==null)f.yearMin=lo;
    if(hi!==null)f.yearMax=hi;
    rest=rest.replace(expr,' ');
  }
  if(/любо[йе]\s+год|без\s+(?:ограничени[йя]\s+по\s+год[ау]|привязки\s+к\s+году)|год\s+неважен/.test(text)){f.yearMin=null;f.yearMax=null;}
  for(const [genre,pat] of GENRE_PATTERNS){
    const rx=new RegExp('(?<![а-яё])(?:'+pat+')[а-яё]*(?![а-яё])','gu');
    const hit=rx.exec(text);
    if(!hit)continue;
    const prefix=text.slice(Math.max(0,hit.index-30),hit.index);
    const negative=/(?:без|кроме|исключи(?:ть)?|только\s+не|не)\s+(?:(?:всяк[а-я]*|каких-либо|жанра|хочу|нужн[а-я]*)\s+)?$/.test(prefix);
    const key=negative?'excludeGenres':'genres';
    const other=negative?'genres':'excludeGenres';
    f[other]=f[other].filter(g=>g!==genre);
    if(!f[key].includes(genre))f[key].push(genre);
    rest=rest.replace(rx,' ');
  }
  if (/^(?:других|больше|иных) (?:деталей|подробностей) (?:не помню|нет)[.!? ]*$/u.test(text.trim())) rest='';
  const query=words([rest,...quoted].join(' ')).filter(w=>tokens(w).length).join(' ').slice(0,1000);
  return {filters:f,query};
}
function updateQuery(previous,query){
  if(!previous||!query)return query||previous||'';
  if(normalize(previous)===normalize(query))return previous;
  return [...new Set([...words(previous),...words(query)])].join(' ').slice(-1500);
}
const suggestions={kind:'Вы ищете фильм или сериал?',genre:'Какой жанр вам ближе?'};
function pickQuestion(cards,state,requested){
  if(state.asked||cards.length<2)return null;
  const kinds=new Set(cards.map(c=>c.kind));
  if(!state.filters.kind&&kinds.size>1)return suggestions.kind;
  const gs=new Set(cards.flatMap(c=>c.genres));
  if(!state.filters.genres.length&&gs.size>1&&(requested==='genre'||!tokens(state.query).length))return suggestions.genre;
  return null;
}
function reason(card,f,query){
  const facts=[card.kind==='series'?'сериал':'фильм',String(card.year),card.genres.join(', ')].filter(Boolean);
  const querySet=new Set(tokens(query));
  const sentences=card.description.match(/[^.!?]+[.!?]?/g)||[card.description];
  const best=sentences.map((s,i)=>({s:s.trim(),overlap:tokens(s).filter(t=>querySet.has(t)).length,i})).sort((a,b)=>b.overlap-a.overlap||a.i-b.i)[0];
  return facts.join(' · ')+(best?.s?' — '+best.s:'');
}
// The legacy adapter may return a complete plan; bundled model adapters report
// an explicit A–D decision. Only use a bundled decision as a hard constraint
// when the current user message provides evidence for it.
function applyPlan(plan, message, before, parsed, next) {
  const supplied=validateFilters(plan.filters ?? {});
  const text=normalize(message);
  const hasQuote= /«[^»]+»|"[^"]+"/u.test(text);
  const evidence=plan.evidence ?? {};
  const quotedHere = value => typeof value==='string' && value.trim().length>1 && text.includes(normalize(value.trim()));
  const isBundled=typeof plan.decision==='string' || plan.evidence!==undefined;
  if (!isBundled && plan.filters) {
    // Custom planners with the original complete-plan contract may supply
    // fields on the first turn. Never overwrite persisted constraints.
    const missing = Object.entries(supplied).filter(([key,value]) =>
      (next.filters[key]==null || (Array.isArray(next.filters[key]) && !next.filters[key].length)) &&
      value!=null && (!Array.isArray(value) || value.length));
    if (before.turn===0) next.filters=validateFilters({...next.filters,...Object.fromEntries(missing)});
  } else if (!hasQuote && Object.hasOwn(plan.filters ?? {},'kind')) {
    const explicit=extractFilters(message,EMPTY_STATE()).filters.kind;
    const grounded=Boolean(evidence.kind && quotedHere(evidence.kind));
    const formatCue=supplied.kind==='series' ? /(?:сери[ийюя]|сезон|эпизод|несколько частей)/u
      : supplied.kind==='film' ? /(?:полн[а-я]* метр|полнометраж|од[а-я]+ сеанс|одну ленту)/u
      : /(?:любо[йе] формат|формат неважен|без разницы|неважно|не принципиальн|кино.{0,10}или сериал|фильм.{0,10}или сериал)/u;
    const localCue=formatCue.test(text);
    // The parser already applied explicit additions, replacements and clears.
    // An inferred format must never undo them or a previous user's choice.
    const explicitClear=before.filters.kind!=null && parsed.filters.kind==null;
    if (!explicit && !explicitClear && (grounded ? formatCue.test(normalize(evidence.kind)) : localCue)) {
      next.filters.kind=supplied.kind;
    }
  }
  const proposed=plan.query?.trim().slice(0,1000);
  if (!proposed || !tokens(proposed).length) return null;
  if (!isBundled) {
    if(!before.turn) next.query=proposed;
    return null;
  }
  // A model can focus the ranking on a plot fragment. Search still receives
  // the accumulated user query. Unquoted paraphrases cannot add source facts.
  if (!hasQuote && quotedHere(evidence.query) && tokens(proposed).every(t=>tokens(evidence.query).includes(t))) return proposed;
  return null;
}

const noise=new Set(tokens('вроде вообще нибудь именно кажется других детали деталей подробности помнится вспоминаю вспомнила вспомнил только уточняю добавлю знаю должно быть котором которой которые историю истории выбрать выбери заголовке названии формате подойдёт нужно такое больше помню посмотреть какой-нибудь нечто говорится человека человек пытается где-то вместе фильм сериал').filter(Boolean));
function plotTerms(text) {return [...new Set(tokens(text).filter(t=>!noise.has(t)))];}
function variants(t) {
  // Productive spelling of the kinship stems and common '-запись' compounds.
  // A compound recording may support «запись», never the reverse inference.
  if (['пап','отец','отц'].includes(t)) return [t,'отец','отц','пап'];
  if (['мам','матер','мать'].includes(t)) return [t,'мам','матер','мать'];
  if (t.length>6 && t.endsWith('запис')) return [t,'запис'];
  return [t];
}
function supportsTerm(term, source) {
  return variants(term).some(a=>source.some(b=>a===b ||
    (Math.min(a.length,b.length)>=5 && (a.startsWith(b)||b.startsWith(a)))));
}
function rankSupported(cards, query, message, focus) {
  const clues=plotTerms(query);
  const focusClues=plotTerms(focus??'');
  const plain=words(message).join(' ');
  const titleText=normalize(query).trim();
  const scored=cards.map((card,index)=>{
    const title=words(card.title).join(' ');
    const exact=!!title && (title===titleText || plain===title ||
      (title.includes(' ') && (' '+plain+' ').includes(' '+title+' ')));
    const source=[...new Set(tokens([card.title,card.description,...(card.keywords??[])].join(' ')).flatMap(variants))];
    const hits=clues.filter(t=>supportsTerm(t,source)).length;
    const focused=focusClues.filter(t=>supportsTerm(t,source)).length;
    return {card,index,exact,hits,focused};
  });
  // Four or more clues require corroboration beyond one shared word. The
  // original BM25 order breaks ties in the amount of independent evidence.
  return scored.filter(row=>row.exact || clues.length<4 || row.hits>=2)
    .sort((a,b)=>Number(b.exact)-Number(a.exact)||b.focused-a.focused||b.hits-a.hits||a.index-b.index);
}
function numericToken(v){return Number.isSafeInteger(v)&&v>=0?v:null;}
const MODES=new Set(['baseline','agent','no_questions','rules','rules_no_questions']);
export async function runTurn({message,state=null,mode='agent',mcpUrl,fetchImpl=fetch,planner=null,signal}){
  const started=performance.now(),trace=[];
  const useModel=['agent','no_questions'].includes(mode);
  const metrics={latency_ms:0,model_calls:0,input_tokens:0,output_tokens:0,model:null,model_mode:useModel?'llm':mode==='baseline'?'baseline':'rules'};
  let before=EMPTY_STATE();
  const response=(status,rest={})=>({status,mode,message:'',question:null,cards:[],state:before,trace,metrics:{...metrics,latency_ms:Math.round((performance.now()-started)*100)/100},...rest});
  try{
    if(!MODES.has(mode))throw Error('Неизвестный режим');
    before=safeState(state);
    if(typeof message!=='string'||!message.trim()||message.length>1500)throw Error('Введите запрос длиной от 1 до 1500 символов.');
    if(!mcpUrl)throw Error('Адрес MCP не задан.');
    if(before.turn>=100)throw Error('Достигнут предел диалога. Начните новый поиск.');
    const parsed=extractFilters(message,before);
    const next={...before,turn:before.turn+1,filters:parsed.filters,query:updateQuery(before.query,parsed.query)};
    let preferred=null,focus=null;
    if(useModel){
      if(typeof planner!=='function')throw Error('Модель не подключена. Подключите её или выберите режим по правилам.');
      metrics.model_calls++;
      const planStarted=performance.now();
      const plan=await planner({message,previous:before,knownFilters:parsed.filters,signal});
      if(!plan||typeof plan!=='object'||Array.isArray(plan)||(typeof plan.query!=='string'&&!plan.filters))throw Error('Модель не вернула план поиска.');
      if(plan.query!==undefined&&typeof plan.query!=='string')throw Error('Модель вернула неверный текст запроса.');
      focus=applyPlan(plan,message,before,parsed,next);
      preferred=plan.clarify;
      metrics.model=plan.model??plan.usage?.model??'LLM';
      metrics.input_tokens=numericToken(plan.usage?.input_tokens);
      metrics.output_tokens=numericToken(plan.usage?.output_tokens);
      metrics.model_decision=typeof plan.decision==='string'?plan.decision.slice(0,80):null;
      trace.push({method:'model/plan',name:metrics.model,params:{message},result:{filters:plan.filters??{},query:plan.query??null,decision:metrics.model_decision,evidence:plan.evidence??null,appliedFilters:next.filters,rankingFocus:focus},ms:Math.round((performance.now()-planStarted)*100)/100});
    }
    // The baseline receives only the currently typed text and filters. It has no conversation memory.
    if(mode==='baseline'){
      const standalone=extractFilters(message,EMPTY_STATE());
      next.query=standalone.query;
      next.filters=standalone.filters;
    }
    const mcp=createMcpClient(mcpUrl,{fetchImpl,trace,signal});
    const {candidates}=await mcp.call('search_catalog',{query:next.query,filters:next.filters,limit:10});
    const cards=candidates.length?(await mcp.call('get_cards',{ids:candidates.map(c=>c.id)})).cards:[];
    const verified=cards.filter(c=>matches(c,next.filters));
    const ranked=mode==='baseline'?null:rankSupported(verified,next.query,message,focus);
    const valid=ranked?ranked.map(row=>row.card):verified;
    if(!valid.length)return response('empty',{state:next,message:'По указанным условиям в каталоге ничего не найдено. Вы можете изменить год, жанр или описание.'});
    const exact=ranked?.[0]?.exact??false;
    const shown=(exact?ranked.filter(r=>r.exact).map(r=>r.card):valid).slice(0,3).map(c=>({...c,reason:reason(c,next.filters,next.query)}));
    // Ask at most once, only if the displayed evidence supports different interpretations.

    const likelyUnique=valid[0]?.id===candidates[0]?.id&&candidates.length>1&&candidates[0].score>0&&candidates[0].score>=candidates[1].score*1.8;
    if(['agent','rules'].includes(mode)&&!exact&&!likelyUnique){
      const question=pickQuestion(valid,next,preferred);
      if(question)return response('clarify',{state:{...next,asked:true},cards:shown,question,message:question});
    }
    return response('results',{state:next,cards:shown,message:shown.length===1?'В каталоге нашёлся один подходящий вариант.':'Подходящие варианты из каталога.'});
  }catch(err){
    const message=err.name==='AbortError'?'Запрос отменён.':String(err.message??err);
    return response('error',{message});
  }
}

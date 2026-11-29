// Constraints describe a viewing offer, separately from the film's catalog metadata.
import {normalize, splitQuotedTitles, stem, words} from './catalog.mjs';

const providerSchema={type:'string',minLength:1,maxLength:60};
export const watchSchema={type:'object',additionalProperties:false,properties:{
  free:{type:'boolean'},audio:{type:'string',pattern:'^[a-z]{2}$'},subtitles:{type:'string',pattern:'^[a-z]{2}$'},
  minHeight:{enum:[360,480,720,1080,1440,2160]},provider:providerSchema,
  excludeProviders:{type:'array',minItems:1,maxItems:16,uniqueItems:true,items:providerSchema},
  languageMatch:{enum:['any','all']},
  region:{type:'string',pattern:'^[A-Z]{2}$'}
}};

export function validateWatchFilters(filters={}){
  if(!filters || typeof filters!=='object' || Array.isArray(filters))throw Error('Некорректные условия просмотра');
  const isProvider=value=>typeof value==='string' && value.trim().length>0 && value.length<=60;
  for(const [key,value] of Object.entries(filters)){
    if(!Object.hasOwn(watchSchema.properties,key))throw Error('Неизвестное условие просмотра: '+key);
    const spec=watchSchema.properties[key];
    let valid;
    if(spec.type==='array'){
      valid=Array.isArray(value) && value.length>=spec.minItems && value.length<=spec.maxItems &&
        value.every(isProvider) && new Set(value.map(normalize)).size===value.length;
    }else if(spec.enum)valid=spec.enum.includes(value);
    else valid=typeof value===spec.type && (!spec.pattern || new RegExp(spec.pattern).test(value)) &&
        (key!=='provider' || isProvider(value));
    if(!valid)throw Error('Некорректное условие просмотра: '+key);
  }
  if(filters.languageMatch && !(filters.audio && filters.subtitles))throw Error('Для выбора формата нужны языки озвучки и субтитров');
  return {...filters,...(filters.excludeProviders?{excludeProviders:[...filters.excludeProviders]}:{})};
}

const languages=[['ru','русск'],['en','английск'],['fr','французск'],['de','немецк'],['es','испанск'],['uk','украинск'],['kk','казахск'],['ja','японск'],['it','итальянск'],['zh','китайск'],['pt','португальск']];
const providers=[
  ['RUTUBE',/(?:rutube|руту(?:б|п))[а-я]*/gu],
  ['VK Видео',/(?:vk|вк)(?:\s*видео)?(?![a-zа-я])/gu],
  ['YouTube',/(?:youtube|ютуб|ютьюб)[а-я]*/gu],
  ['Мосфильм',/(?:(?:на\s+)?(?:сайт[а-я]*\s+|площадк[а-я]*\s+)?мосфильм[а-я]*)/gu],
  ['Blender Foundation',/blender(?:\s+(?:studio|foundation))?/gu],
  ['Netflix',/(?:netflix|нетфликс)[а-я]*/gu],
  ['Кинопоиск',/кинопоиск[а-я]*/gu],
  ['Okko',/(?:okko|окко)/gu],['Иви',/(?<![а-яa-z])(?:иви|ivi)(?![а-яa-z])/gu],
  ['Wink',/(?<![а-яa-z])(?:wink|винк)[а-я]*(?![а-яa-z])/gu],
  ['Premier',/(?<![а-яa-z])premier(?![a-z])/gu],['Disney+',/disney\s*\+?/gu],
  ['Apple TV',/apple\s*tv\+?/gu],['Amazon Prime Video',/(?:amazon\s+)?prime\s+video/gu]
];
const regions=[['RU','росси[ияю]|рф'],['KZ','казахстан[еа]?'],['US','сша'],['DE','германи[ияю]'],['BY','беларус[ьи]'],['FR','франци[июя]'],['CA','канад[аеы]'],['GB','(?:великобритани[июя]|англии)'],['UZ','узбекистан[ае]?'],['AM','армени[июя]'],['GE','грузи[июя]']];
const watchIntent=/(?:где|как|ссылк[ауи]?)[^.!?«»]{0,32}(?:смотреть|посмотреть|глянуть|увидеть\s+онлайн)|(?:ссылк[ауи]?\s+на\s+(?:фильм|сериал|просмотр|видео)|площадк[ауеи]\s+(?:для\s+)?просмотр|где\s+(?:он|она)\s+(?:доступ|есть)|бесплатн[оы]|озвучк|субтитр|дубляж|стриминг|смотреть\s+онлайн)/u;

const langWord='(?:'+languages.map(([,prefix])=>prefix).join('|')+')[а-я]*';
const medium='(?:субтитр|дорожк|аудио|озвучк|дубляж|перевод|звук)[а-я]*';
const languagePattern=new RegExp('(?<![а-я])(?:('+langWord+')\\s+)?('+medium+')(?:\\s+(?:на\\s+)?('+langWord+'))?', 'gu');
const languageCode=word=>languages.find(([,prefix])=>word?.startsWith(prefix))?.[0];
const fieldFor=word=>word.startsWith('субтитр')?'subtitles':'audio';

// Keep each language next to its own medium. Only adjacent coordinated media
// can share an adjective (e.g. «русская озвучка или субтитры»).
function parseLanguages(text,filters){
  let used=false;
  function clear(field){delete filters[field]; delete filters.languageMatch;used=true;}
  const drop=new RegExp('(?<![а-я])вместо\\s+(?:'+langWord+'\\s+)?('+medium+')','gu');
  text=text.replace(drop,(_,noun)=>{clear(fieldFor(noun));return ' ';});
  const optional=new RegExp('('+medium+')\\s+(?:не\\s*важн[а-я]*|не\\s+обязательн[а-я]*)','gu');
  text=text.replace(optional,(_,noun)=>{clear(fieldFor(noun));return ' ';});
  const parts=[...text.matchAll(languagePattern)].map(hit=>({
    start:hit.index,end:hit.index+hit[0].length,field:fieldFor(hit[2]),language:languageCode(hit[1]||hit[3])
  }));
  if(parts.length===1 && parts[0].language){
    const part=parts[0],other=part.field==='audio'?'subtitles':'audio';
    const prefix=text.slice(0,part.start).trim();
    if(/(?:только|вместо этого)(?:\s+с)?$/u.test(prefix))clear(other);
    else if(filters[other] && /^(?:а\s+)?(?:или|либо)(?:\s+с)?$/u.test(prefix))filters.languageMatch='any';
    else if(filters[other] && /^(?:а\s+)?(?:и|еще|также)(?:\s+с)?$/u.test(prefix))delete filters.languageMatch;
  }
  for(let i=1;i<parts.length;i++){
    const left=parts[i-1],right=parts[i];
    const join=text.slice(left.end,right.start).trim().match(/^,?\s*(и|или|либо)\s*(?:с|со)?$/u);
    if(!join || left.field===right.field)continue;
    left.language??=right.language;
    right.language??=left.language;
    if(left.language && right.language){
      if(join[1]==='и')delete filters.languageMatch;
      else filters.languageMatch='any';
    }
  }
  // Replace right-to-left so the recorded offsets still refer to this text.
  for(const part of [...parts].reverse()){
    if(part.language)text=text.slice(0,part.start)+' '+text.slice(part.end);
  }
  for(const part of parts){
    if(!part.language)continue;
    filters[part.field]=part.language;
    used=true;
  }
  const bareLanguage=new RegExp('(?<![а-я])(?:на\\s+|по[- ])('+langWord+')|('+langWord+')\\s+язык[а-я]*','gu');
  text=text.replace(bareLanguage,(_,a,b)=>{filters.audio=languageCode(a||b);used=true;return ' ';});
  return {text,used};
}

function parseProviders(text,filters,candidate){
  const mentions=[];
  for(const [name,pattern] of providers){
    for(const hit of text.matchAll(pattern))mentions.push({name,start:hit.index,end:hit.index+hit[0].length});
  }
  // Support named platforms outside the built-in aliases as well. A caller
  // spelling «на Example» or «на платформе example» supplies the name.
  const generic=/(?:на|через)\s+(?:площадк[аеу]|платформ[аеу]|сервисе?|сайт[еа]?)\s+([а-яa-z0-9+.-]{2,40})/gu;
  for(const hit of text.matchAll(generic)){
    const end=hit.index+hit[0].length;
    const start=end-hit[1].length;
    if(!mentions.some(m=>m.start<end && start<m.end))mentions.push({name:hit[1],start,end});
  }
  if(candidate && !/^(?:hd|fhd|uhd|full|sintel|home)$/iu.test(candidate)){
    const name=normalize(candidate);
    const matches=[...text.matchAll(/(?:на|через)\s+([a-z][a-z0-9+.-]*)/gu)];
    for(const hit of matches.filter(item=>item[1]===name)){
      const end=hit.index+hit[0].length,start=end-name.length;
      if(!mentions.some(m=>m.start<end && start<m.end))mentions.push({name:candidate,start,end});
    }
  }
  mentions.sort((a,b)=>a.start-b.start);
  const exclusionPrefix=/(?:не|ни|без|кроме|исключая|исключи(?:ть)?)\s+(?:(?:на|через|сайт[а-я]*|площад(?:к[а-я]*|ок)|платформ[а-я]*|сервис[а-я]*)\s+)*$/u;
  let previous=null;
  const excluded=new Set(filters.excludeProviders??[]);
  let clean='',cursor=0;
  for(const part of mentions){
    const gap=text.slice(cursor,part.start);
    // Also carry an exclusion across a bare coordinated list, as in «кроме X и Y».
    const negative=exclusionPrefix.test(gap) ||
      Boolean(previous?.negative && /^\s*(?:,|и|или|ни)\s*(?:на\s+)?$/u.test(gap));
    if(negative){
      excluded.add(part.name);
      if(normalize(filters.provider||'')===normalize(part.name))delete filters.provider;
    }else{
      filters.provider=part.name;
      excluded.delete(part.name);
    }
    clean+=gap.replace(exclusionPrefix,' ').replace(/(?:на|через)\s+(?:сайт[а-я]*|площадк[а-я]*|платформ[а-я]*|сервис[а-я]*)\s+$/u,' ')+' ';
    cursor=part.end;
    previous={negative};
  }
  if(mentions.length){
    if(excluded.size)filters.excludeProviders=[...excluded];
    else delete filters.excludeProviders;
  }
  return {text:clean+text.slice(cursor),used:mentions.length>0};
}

export function parseWatchRequest(message,previous,force=false){
  const {titles,rest:unquoted}=splitQuotedTitles(message);
  const quoted=titles.map(normalize);
  let text=normalize(unquoted);
  const filters={...(previous||{})};
  const candidateRegion=unquoted.match(/(?:^|[^а-яА-ЯёЁ])(?:[Вв]|[Ии]з|[Дд]ля)\s+([А-ЯЁ][а-яё]{2,})(?:[.?!,]|$|\s)/u)?.[1];
  const candidateProvider=unquoted.match(/(?:^|[^а-яА-ЯёЁ])(?:[Нн]а|[Чч]ерез)\s+([A-Z][A-Za-z0-9+.-]+)(?:[.?!,]|$|\s)/u)?.[1];
  let active=force || !!previous || watchIntent.test(text);
  function replace(regex,change){
    text=text.replace(regex,(...args)=>{active=true;change(...args);return ' ';});
  }
  replace(/(?:без\s+оплаты|бесплатн(?:о|[а-я]+)|за\s+0\s*(?:рублей|руб|₽))/gu,()=>{filters.free=true;});
  replace(/(?:можно\s+(?:и\s+)?платно|любая\s+цена|цена\s+неважна)/gu,()=>{delete filters.free;});
  replace(/(?<![а-я])платно(?![а-я])/gu,()=>{filters.free=false;});
  replace(/(?:в\s+любом\s+качестве|качество\s+неважно)/gu,()=>{delete filters.minHeight;});
  replace(/(?<![a-zа-я0-9])(?:full[ -]?hd|fhd|ultra[ -]?hd|uhd|4\s*[kк]|2\s*[kк]|hd|(?:360|480|720|1080|1440|2160)(?:\s*[pр])?)(?![a-zа-я0-9])/gu,hit=>{
    const format=hit.replace(/[ -]/gu,'');
    filters.minHeight={'hd':720,'fullhd':1080,'fhd':1080,'ultrahd':2160,'uhd':2160,'4k':2160,'4к':2160,'2k':1440,'2к':1440}[format] ?? parseInt(format,10);
  });
  const language=parseLanguages(text,filters);
  const platform=parseProviders(language.text,filters,active?candidateProvider:null);
  text=platform.text;
  active ||= language.used || platform.used;
  if(active){
    replace(/регион(?:е)?\s+([a-z]{2})(?![a-z])/gu,(_,country)=>{filters.region=country.toUpperCase();});
  }
  const listingRegion = active || /(?:доступ|смотреть|просмотр|показывают|регион)/u.test(text);
  if(listingRegion)for(const [region,pattern] of regions)replace(new RegExp('(?<![а-я])(?:в|из|для)\\s+(?:'+pattern+')(?![а-я])','gu'),()=>{filters.region=region;});
  replace(/(?:на\s+)?люб(?:ой|ая)\s+площадк[а-я]*|площадка\s+неважна/gu,()=>{delete filters.provider;delete filters.excludeProviders;});
  replace(/(?:в\s+)?люб(?:ом|ой)\s+регион[а-я]*|регион\s+неважен/gu,()=>{delete filters.region;});
  if(!active)return null;
  let question=null;
  const residualCountry=(quoted.length || previous) &&
    /(?:^|[^а-я])(?:в|из|для)\s+(?!(?:фильм|комеди|формат|качеств|хорош|нормальн|высок|каталог|семь|разрешени|свободн|лучш|любом|оригинал|официальн))[а-я]{3,}(?=\s|[.!?,]|$)/u.test(text);
  if(residualCountry || candidateRegion && (watchIntent.test(normalize(unquoted)) || previous) &&
    !regions.some(([,pattern])=>new RegExp('^(?:'+pattern+')$','u').test(normalize(candidateRegion))) &&
    !providers.some(([,pattern])=>new RegExp(pattern.source,'u').test(normalize(candidateRegion))) &&
    !/^(?:СМИ|СССР|HD|Full|Dolby|IMAX)$/iu.test(candidateRegion)){
    question='Для проверки страны укажите её двухбуквенный код, например «регион RU».';
  }
  if(/(?:на|через)\s+[^.!?]{0,24}(?:площадк|платформ|сайт|сервис)[а-я]*/u.test(text)){
    question='Укажите название площадки, например «на RUTUBE».';
  }
  if(/(?:без|не с|не на)\s+(?:(?:русск[а-я]*|английск[а-я]*)\s+)?(?:субтитр|озвучк|дубляж|реклам|регистраци|подписк)/u.test(normalize(unquoted)) ||
     /(?:по подписке|аренд[ау]|покупк[ау]|hdr|dolby|8k|8к)/u.test(normalize(unquoted))){
    question='Для этого условия в реестре нет отдельного подтверждения. Можно уточнить цену, площадку, язык или разрешение в пикселях.';
  }
  if(/(?:хорош|нормальн|высок)[а-я]*\s+качеств/u.test(text) && !filters.minHeight){
    question='Какое минимальное разрешение вам подойдёт: 720p, 1080p или 4K?';
    text=text.replace(/(?:хорош|нормальн|высок)[а-я]*\s+качеств[а-я]*/gu,' ');
  }else if(/(?:озвучк|аудио|дубляж|субтитр|перевод)[а-я]*/u.test(text)){
    question='Укажите язык и формат перевода, например «с русской озвучкой» или «с русскими субтитрами».';
    text=text.replace(/(?:озвучк|аудио|дубляж|субтитр|перевод)[а-я]*/gu,' ');
  }
  const cleaned=text
    .replace(/ссылк[а-я]*|площадк[а-я]*|доступ(?:н[а-я]*)?|качест[а-я]*|посмотреть|посмотри|просмотр[а-я]*|смотр[а-я]*|онлайн|легальн[а-я]*|официальн[а-я]*|подписк[а-я]*|перейти|бесплатн[а-я]*|полност[а-я]*|целиком|найдется|видеосервис[а-я]*|разрешени[а-я]*|пожалуйста|(?:не\s+)?ниже/gu,' ')
    .replace(/(?<![а-я])(?:тогда|устроит|устроят|подойдет|подойдут|его|ее|него|них|этот|этого|это|эту|эти|этих|этом|этой|него|нее|он|она|они|где|дай|дайте|мне|могу|можно|будет|хотя|бы|лишь|только)(?![а-я])/gu,' ');
  return {filters, text:quoted.length?'«'+quoted.join(' ')+'» '+cleaned:cleaned,quoted:quoted.length>0,title:quoted.join(' '),question};
}

export function titleInQuery(title,query){
  const needle=words(title).join(' ');
  const haystack=words(query).join(' ');
  const inflected=words(title).map(stem).join(' ');
  const phrase=words(query).map(stem).join(' ');
  return !!needle && (needle===haystack || inflected===phrase ||
    (needle.includes(' ') && (' '+phrase+' ').includes(' '+inflected+' ')));
}

export function httpSource(value){
  if(typeof value!=='string')return false;
  try{
    const u=new URL(value);
    return u.protocol==='https:' && !u.username && !u.password && !u.port &&
      /(^|\.)(?:rutube\.ru|vkvideo\.ru|vk\.com|mosfilm\.ru|youtube\.com|youtu\.be|blender\.org|peach\.blender\.org)$/.test(u.hostname);
  }catch{return false;}
}

export function checkOffers(cardIds, offers, conditions){
  const filters=validateWatchFilters(conditions);
  return {items:cardIds.map(id=>{
    const matches=[], unknown=new Set(),seen=new Set();
    const rows=offers.filter(o=>o.cardId===id && httpSource(o.url) && httpSource(o.source) && /^\d{4}-\d{2}-\d{2}$/.test(o.checkedAt));
    for(const row of rows){
      const missing=[];
      let compatible=true;
      for(const [key,wanted] of Object.entries(filters)){
        if(['audio','subtitles','languageMatch'].includes(key))continue;
        const field={minHeight:'maxHeight',region:'regions',excludeProviders:'provider'}[key]??key;
        const value=row[field];
        if(value==null){missing.push(field==='provider'?'provider':key);continue;}
        let fits;
        if(key==='minHeight')fits=value>=wanted;
        else if(key==='provider')fits=normalize(value)===normalize(wanted);
        else if(key==='excludeProviders')fits=!wanted.some(p=>normalize(p)===normalize(value));
        else fits=Array.isArray(value)?value.includes(wanted):value===wanted;
        if(!fits){compatible=false;break;}
      }
      if(!compatible)continue;
      const media=['audio','subtitles'].filter(key=>filters[key]);
      const knownMatch=key=>row[key]?.includes(filters[key]);
      const unknownMedia=media.filter(key=>row[key]==null);
      if(filters.languageMatch==='any'){
        if(!media.some(knownMatch)){
          if(!unknownMedia.length)compatible=false;
          else missing.push(...unknownMedia);
        }
      }else{
        if(media.some(key=>row[key]!=null && !knownMatch(key)))compatible=false;
        missing.push(...unknownMedia);
      }
      if(!compatible)continue;
      if(missing.length){missing.forEach(k=>unknown.add(k));continue;}
      if(!seen.has(row.url)){matches.push(row);seen.add(row.url);}
    }
    return {id,status:matches.length?'match':!rows.length||unknown.size?'unknown':'unavailable',offers:matches,unknownFields:matches.length?[]:[...unknown]};
  })};
}

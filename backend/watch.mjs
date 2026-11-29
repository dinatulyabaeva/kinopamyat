// Constraints describe a viewing offer, separately from the film's catalog metadata.
import {normalize, stem, words} from './catalog.mjs';

export const watchSchema={type:'object',additionalProperties:false,properties:{
  free:{type:'boolean'},audio:{type:'string',pattern:'^[a-z]{2}$'},subtitles:{type:'string',pattern:'^[a-z]{2}$'},
  minHeight:{enum:[360,480,720,1080,1440,2160]},provider:{type:'string',minLength:1,maxLength:60},
  region:{type:'string',pattern:'^[A-Z]{2}$'}
}};

export function validateWatchFilters(filters={}){
  if(!filters || typeof filters!=='object' || Array.isArray(filters))throw Error('Некорректные условия просмотра');
  for(const [key,value] of Object.entries(filters)){
    const spec=watchSchema.properties[key];
    if(!Object.hasOwn(watchSchema.properties,key) ||
      (spec.enum?!spec.enum.includes(value):typeof value!==spec.type) ||
      (spec.pattern && !(new RegExp(spec.pattern)).test(value)) ||
      (key==='provider' && (!value.trim() || value.length>60)))throw Error('Некорректное условие просмотра: '+key);
  }
  return {...filters};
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

export function parseWatchRequest(message,previous,force=false){
  const quoted=[];
  let text=normalize(message).replace(/«([^»]+)»|"([^"]+)"/gu,(_,a,b)=>{quoted.push(a??b);return ' ';});
  const filters={...(previous||{})};
  const unquoted=message.replace(/«[^»]+»|"[^"]+"/gu,' ');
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
  for(const [key,start] of languages){
    const lang=start+'[а-я]*';
    replace(new RegExp('(?:с\\s+)?(?:'+lang+'\\s+субтитр[а-я]*|субтитр[а-я]*\\s+(?:на\\s+)?'+lang+')','gu'),()=>{filters.subtitles=key;});
    replace(new RegExp('(?:с\\s+)?(?:'+lang+'\\s+(?:дорожк|аудио|озвучк|дубляж|перевод|звук|язык)[а-я]*|(?:дорожк|аудио|озвучк|дубляж|перевод|звук)[а-я]*\\s+(?:на\\s+)?'+lang+'|(?:на|по[- ])\\s*'+lang+')','gu'),()=>{filters.audio=key;});
  }
  for(const [provider,pattern] of providers)replace(pattern,()=>{filters.provider=provider;});
  if(active){
    replace(/(?:на|через)\s+(?:площадк[аеу]|платформ[аеу]|сервисе?|сайт[еа]?)\s+([а-яa-z0-9+.-]{2,40})/gu,(_,name)=>{filters.provider=name;});
    if(candidateProvider && !providers.some(([,p])=>new RegExp(p.source,'u').test(normalize(candidateProvider))) &&
       !/^(?:hd|fhd|uhd|full|sintel|home)$/iu.test(candidateProvider))filters.provider=candidateProvider;
    replace(/регион(?:е)?\s+([a-z]{2})(?![a-z])/gu,(_,country)=>{filters.region=country.toUpperCase();});
  }
  const listingRegion = active || /(?:доступ|смотреть|просмотр|показывают|регион)/u.test(text);
  if(listingRegion)for(const [region,pattern] of regions)replace(new RegExp('(?<![а-я])(?:в|из|для)\\s+(?:'+pattern+')(?![а-я])','gu'),()=>{filters.region=region;});
  replace(/(?:на\s+)?люб(?:ой|ая)\s+площадк[а-я]*|площадка\s+неважна/gu,()=>{delete filters.provider;});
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
  if(/(?:без|не с|не на)\s+[^.!?]{0,15}(?:субтитр|озвучк|дубляж|реклам|регистраци|подписк|rutube|youtube|мoсфильм|мосфильм)/u.test(normalize(unquoted)) ||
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
    .replace(/(?<![а-я])(?:его|ее|него|них|этот|этого|это|эту|эти|этих|этом|этой|него|нее|он|она|они|где|дай|дайте|мне|могу|можно|будет|хотя|бы|лишь|только)(?![а-я])/gu,' ');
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
      const compatible=Object.entries(filters).every(([key,wanted])=>{
        const value=row[{minHeight:'maxHeight',region:'regions'}[key]??key];
        if(value==null){missing.push(key);return true;}
        if(key==='minHeight')return value>=wanted;
        if(Array.isArray(value))return value.includes(wanted);
        if(key==='provider')return normalize(value)===normalize(wanted);
        return value===wanted;
      });
      if(!compatible)continue;
      if(missing.length){missing.forEach(k=>unknown.add(k));continue;}
      if(!seen.has(row.url)){matches.push(row);seen.add(row.url);}
    }
    return {id,status:matches.length?'match':!rows.length||unknown.size?'unknown':'unavailable',offers:matches,unknownFields:matches.length?[]:[...unknown]};
  })};
}

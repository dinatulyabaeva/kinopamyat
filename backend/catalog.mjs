// Original compact BM25 implementation. Index and query share Russian normalization.
export const GENRES = ['детектив','драма','комедия','фантастика','приключения','триллер','мелодрама','семейный','документальный','анимация','фэнтези','ужасы','история','боевик','биография','музыка','спорт','военный','криминал','аниме','вестерн','короткометражка','мюзикл'];
const stop = new Set(('а без бы был была были было быть в вам вас весь во вот все всё где да даже для до его ее если есть еще же за зачем здесь и из или им их к как какая какие какой котором который который которую которых котором когда кто ли либо мне может мой мы на над надо найти наш не него нет ни но ну о об один он она они оно от по под пока помню после почему при про просто пусть раз с сам сама себе сейчас со снят снятая снятые снято снятый так также такой там то только том тут ты у уже что что-то чтобы эта эти это этот я хочу ищу найди найти покажи показь подбери подобрать нужен нужна нужны нужен можно пожалуйста смотреть посмотреть посмотри подскажите порекомендуй посоветуй фильм фильмы фильма фильмов фильмом кино кинофильм картину картина сериал сериала сериалы сериалов мини минисериал кинолента лента ленты мультфильм мультфильмы год годы лет году года годов годах жанр жанре жанра годов выпуск выпуска выпущен вышел вышла вышли экран экране экраны ранее позже начиная включительно новее старше раньше среди вариант варианты интересует остается оставь нужен сюжет сюжетом про рассказывает рассказывается речь идет главный главная героя героиня герой герои история также добавь теперь лучше давай вместо пожалуйста хочу хотелось напоминает кажется кажется называется названию название названием который которая которых этом эту эти такие себе какое любом любой все равно неточно похоже одном одной зрителю помощь вообще совсем еще никаких кроме исключи исключить безо помнишь скорее рекомендуй предпочитаю ограничение новые новый новая можно ли годы между примерно точнее до').split(/\s+/));
const ends = /(иями|ями|ами|ого|ему|ому|ыми|ими|его|ее|ей|ие|ые|ое|ой|ий|ый|ая|яя|ую|юю|их|ых|ам|ям|ах|ях|ов|ев|ом|ем|ью|ия|ии|ию|ий|ей|ою|ею|ию|а|я|ы|и|о|у|ю|е|ь)$/u;
export const normalize = s => String(s).toLocaleLowerCase('ru').replaceAll('ё','е');
// A title can contain its own guillemets, e.g. «Операция «Ы» и другие приключения Шурика».
export function splitQuotedTitles(input){
  const titles=[];
  let rest='',cursor=0;
  for(let start=0;start<input.length;start++){
    const open=input[start];
    if(open!=='«' && open!=='"')continue;
    let end=start+1,depth=1;
    for(;end<input.length;end++){
      const char=input[end];
      if(open==='«' && char==='«')depth++;
      if((open==='«' && char==='»') || (open==='"' && char==='"'))depth--;
      if(depth===0)break;
    }
    if(depth!==0)break;
    if(end>start+1){
      titles.push(input.slice(start+1,end));
      rest+=input.slice(cursor,start)+' ';
      cursor=end+1;
    }
    start=end;
  }
  return {titles,rest:rest+input.slice(cursor)};
}
export function stem(word) {
  if (word.length < 4) return word;
  // Only strip endings in RV, i.e. after the first vowel.
  const p = word.search(/[аеиоуыэюя]/u);
  if (p < 0) return word;
  const suffix = word.slice(p+1);
  const trimmed = suffix.replace(ends,'');
  const out = word.slice(0,p+1)+trimmed;
  return out.length >= 3 ? out : word;
}
export const words = s => normalize(s).match(/[\p{L}\p{N}]+/gu) || [];
export const tokens = s => words(s).filter(x => !stop.has(x) && x.length > 1 && !/^\d{4}$/.test(x)).map(stem);
export const blankFilters = () => ({kind:null,genres:[],excludeGenres:[],yearMin:null,yearMax:null});
export function validateFilters(filters = {}) {
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) throw Error('Фильтры должны быть объектом');
  if (Object.keys(filters).some(k=>!Object.hasOwn(blankFilters(),k))) throw Error('Неизвестный фильтр');
  if (filters.kind != null && !['film','series'].includes(filters.kind)) throw Error('Тип должен быть film или series');
  for (const k of ['yearMin','yearMax']) if (filters[k] != null && (!Number.isInteger(filters[k]) || filters[k]<1800 || filters[k]>2199)) throw Error('Проверьте границы года');
  for (const k of ['genres','excludeGenres']) if (filters[k] != null && (!Array.isArray(filters[k]) || filters[k].length>12 || filters[k].some(x=>typeof x!=='string'||x.length>60||!x.trim()))) throw Error('Некорректный список жанров');
  return {...blankFilters(),...filters,genres:(filters.genres??[]).map(normalize),excludeGenres:(filters.excludeGenres??[]).map(normalize)};
}
export function matches(card,f){
  const gs=card.genres.map(normalize);
  return (!f.kind || card.kind===f.kind) && (f.yearMin==null || card.year>=f.yearMin) && (f.yearMax==null || card.year<=f.yearMax) && f.genres.every(g=>gs.includes(g)) && f.excludeGenres.every(g=>!gs.includes(g));
}
export function createCatalog(cards) {
  const byId=new Map();
  const df=new Map();
  let lengths=0;
  const docs=cards.map(c=>{
    if(typeof c.id!=='string'||byId.has(c.id)||typeof c.title!=='string'||!['series','film'].includes(c.kind)||!Number.isInteger(c.year)||!Array.isArray(c.genres)||typeof c.description!=='string') throw Error('Некорректная карточка или повтор ID');
    byId.set(c.id,c);
    const t=tokens([c.title,c.title,c.title,c.description,...(c.keywords||[]),...c.genres].join(' '));
    const tf=new Map();
    for(const w of t)tf.set(w,(tf.get(w)||0)+1);
    for(const w of tf.keys())df.set(w,(df.get(w)||0)+1);
    lengths+=t.length;
    return {c,tf,n:t.length};
  });
  const avg=lengths/(docs.length||1)||1;
  function search(query,filters={},limit=10,excludeIds=[]){
    const excluded=new Set(excludeIds);
    const f=validateFilters(filters);
    const terms=[...new Set(tokens(query))];
    const clean=normalize(query).trim();
    const out=[];
    for(const {c,tf,n} of docs){
      if(excluded.has(c.id) || !matches(c,f))continue;
      const exact = !!clean && normalize(c.title)===clean;
      let score=0, hits=0;
      for(const t of terms){
        const freq=tf.get(t);
        if(!freq) continue;
        hits++;
        score+=Math.log(1+(docs.length-df.get(t)+.5)/(df.get(t)+.5)) * (freq*2.2)/(freq+1.2*(.25+.75*n/avg));
      }
      if(exact)score+=20;
      if(terms.length&&!hits&&!exact)continue;
      out.push({id:c.id,score:Number(score.toFixed(5)),matchedTerms:hits});
    }
    out.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id,'en'));
    return {candidates:out.slice(0,limit),total:out.length};
  }
  function get(ids){return {cards:ids.flatMap(id=>byId.has(id)?[byId.get(id)]:[]),missing:ids.filter(id=>!byId.has(id))};}
  return {search,get};
}

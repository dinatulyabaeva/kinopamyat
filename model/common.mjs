export const MODEL_ID = 'onnx-community/Qwen2.5-0.5B-Instruct';
export const MODEL_REVISION = '22942cb7d7ba4cc81bb4673549ca4d4614469b5e';
export const MODEL_RUNTIME = '3.8.1';

export const instruction = 'Classify the format requested by the viewer in their latest Russian message. Choose one English word: series (episodes or a series), movie (a single full-length film), any (they explicitly accept either format), or other (a plot, title, year or no format preference). Output only one word.';
export const demonstrations=[
  ['Мечтаю посмотреть несколько серий','series'],
  ['Кино на один вечер, полнометражное','movie'],
  ['Это про опытного хирурга','other'],
  ['Неважно, кино или сериал','any'],
  ['Сериал про спортсменов','series']
];
export const classMap={series:'C',movie:'B',any:'D',other:'A'};

export function planFromClass(letter, usage, model){
  const plan = {model, usage, filters:{}, clarify: 'kind'};
  if(letter === 'B' || letter === 'C') { plan.filters = {kind:letter === 'B' ? 'film' : 'series'}; plan.clarify = null; }
  if(letter === 'D') { plan.filters = {kind:null}; plan.clarify = null; }
  return plan;
}

export async function makeOnnxPlanner(lib, options) {
  const { AutoModelForCausalLM, AutoTokenizer } = lib;
  const common = {revision:MODEL_REVISION, local_files_only:Boolean(options.localOnly), progress_callback:options.progress};
  const modelPath = options.path || MODEL_ID;
  const tokenizer = await AutoTokenizer.from_pretrained(modelPath, common);
  const model = await AutoModelForCausalLM.from_pretrained(modelPath, {
    ...common,dtype:'q8',device:options.device || 'wasm',
    session_options: options.sessionOptions || {}
  });
  const labels=Object.keys(classMap);
  const labelIds=labels.map(letter=>tokenizer.encode(letter,{add_special_tokens:false})[0]);
  async function planner({message,signal}){
    signal?.throwIfAborted();
    const input = tokenizer.apply_chat_template([
      {role:'system',content:instruction},...demonstrations.flatMap(([text,label])=>[{role:'user',content:text},{role:'assistant',content:label}]),{role:'user',content:String(message).slice(0,1200)}
    ],{tokenize:false,add_generation_prompt:true});
    const tokens = tokenizer(input);
    const nTokens = Number(tokens.input_ids.dims.at(-1));
    // Generate one real autoregressive step and use its logits for a constrained
    // four-token vocabulary. This is equivalent to greedy, grammar-constrained decoding.
    let letter;
    const restrict=(_ids,logits)=>{
      const scores=labelIds.map(id=>Number(logits.data[id]));
      const best=scores.indexOf(Math.max(...scores));
      letter=classMap[labels[best]];
      logits.data.fill(-Infinity);
      logits.data[labelIds[best]]=0;
      return logits;
    };
    await model.generate({...tokens,max_new_tokens:1,do_sample:false,logits_processor:[restrict]});
    if(!letter)throw Error('Модель не вернула класс формата.');
    signal?.throwIfAborted();
    return {...planFromClass(letter,{model:MODEL_ID,input_tokens:nTokens,output_tokens:1},MODEL_ID),decision:letter};
  }
  planner.model=MODEL_ID; planner.close=()=>model.dispose();
  return planner;
}

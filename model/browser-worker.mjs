import {makeOnnxPlanner} from './common.mjs';
let planner;
self.onmessage=async ({data})=>{
  const {id,op}=data;
  try{
    if(op==='init'){
      const lib=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js');
      lib.env.allowLocalModels=false;
      if(lib.env.backends?.onnx?.wasm) lib.env.backends.onnx.wasm.numThreads=1;
      planner=await makeOnnxPlanner(lib,{device:'wasm',progress(evt){
        if(evt.status==='progress' && evt.file) self.postMessage({id,progress:evt.file.split('/').pop()+' · '+Math.round(evt.progress||0)+'%'});
      }});
      self.postMessage({id,value:true});
    }else if(op==='infer'){
      if(!planner) throw Error('Модель ещё не загружена.');
      self.postMessage({id,value:await planner({message:data.message})});
    }
  }catch(err){self.postMessage({id,error:String(err?.message||err).slice(0,350)})}
};

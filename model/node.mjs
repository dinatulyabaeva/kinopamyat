import {makeOnnxPlanner} from './common.mjs';
export async function createNodePlanner(){
  const lib = await import('@huggingface/transformers');
  const local = process.env.QWEN_MODEL_DIR;
  return makeOnnxPlanner(lib,{path:local,localOnly:!!local,device:'cpu',
    sessionOptions:{intraOpNumThreads:Number(process.env.QWEN_THREADS||3),interOpNumThreads:1}});
}

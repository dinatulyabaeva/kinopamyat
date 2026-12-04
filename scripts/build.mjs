import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {typeFor} from './paths.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
process.chdir(root);
const run=(args)=>execFileSync(args[0],args.slice(1),{cwd:root,stdio:'inherit'});
if(fs.existsSync('scripts/prepare-defense.mjs') && fs.existsSync('evaluation/report.json'))run(['node','scripts/prepare-defense.mjs']);
run(['python3','scripts/source-snapshot.py','--snapshot-only']);
const assets={};
const set=(url,disk,mime=typeFor(url))=>assets[url]={type:mime,b64:fs.readFileSync(disk).toString('base64')};
function walk(dir,add){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())walk(f,add);else add(f)}}
walk('ui',f=>set('/'+f,f));
for(const f of ['backend/agent.mjs','backend/catalog.mjs','backend/mcp.mjs','backend/watch.mjs','model/planner.mjs','model/browser-worker.mjs','model/common.mjs','site/defense.html','site/source.html','evaluation/fresh/blind.json','evaluation/report.json','evaluation/v2/report.json','evaluation/v2/report-v21.json'])if(fs.existsSync(f))set('/'+f,f);
set('/brief.pdf','docs/brief.pdf');
set('/source.zip','.publish/source.zip');
set('/api/source-tree.json','.publish/tree.json','application/json');
for(const f of JSON.parse(fs.readFileSync('.publish/tree.json','utf8')))set('/files/'+f,'.publish/source/'+f,'text/plain; charset=utf-8');
for(const file of ['HEAD','info/refs','objects/info/packs'])set('/repo.git/'+file,'.publish/repo.git/'+file,'text/plain');
walk('.publish/repo.git/objects/pack', f=>{if(/\.(pack|idx)$/.test(f))set('/repo.git/'+f.split('repo.git/')[1],f,'application/octet-stream')});
fs.writeFileSync('.publish/assets.json',JSON.stringify(assets));
const contents=`
import {makeRouter} from '../site/router.mjs';
import catalog from '../data/catalog.json';
import watchCatalog from '../data/watch-catalog.json';
import wikidataCatalog from '../data/wikidata-catalog.json';
import watchOffers from '../data/watch-offers.json';
import assets from './assets.json';
const read=async key=>{const a=assets[key];if(!a)return;const binary=atob(a.b64);const bytes=new Uint8Array(binary.length);for(let j=0;j<binary.length;j++)bytes[j]=binary.charCodeAt(j);return {bytes,type:a.type}};
const route=makeRouter({catalog,wikidataCatalog,watchCatalog,watchOffers,read,hostedIdentity:true});
export default {fetch(request,env){return route(request,env)}};
`;
fs.writeFileSync('.publish/worker.mjs',contents);
fs.mkdirSync('dist/server',{recursive:true});
await build({entryPoints:['.publish/worker.mjs'],bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,outfile:'dist/server/index.js'});
if(fs.existsSync('.openai/hosting.json')){
  fs.mkdirSync('dist/.openai',{recursive:true});
  fs.copyFileSync('.openai/hosting.json','dist/.openai/hosting.json');
}
console.log('Worker bytes:',fs.statSync('dist/server/index.js').size);

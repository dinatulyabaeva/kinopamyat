// Inspect a public synthetic catalog with the same MCP tools as a generic coding assistant.
import {writeFile} from 'node:fs/promises';
import {createMcpClient} from '../../backend/mcp.mjs';
const [turn, query, filterJson, endpoint = 'http://127.0.0.1:9137/api/mcp'] = process.argv.slice(2);
if (!/^[A-Za-z0-9_-]+$/.test(turn || '') || !query || !filterJson) {
  throw Error('node docs/harness/call.mjs Q04 "слова запроса" \'{"kind":"film"}\' [URL]');
}
const trace=[];
const client = createMcpClient(endpoint,{trace});
const filters=JSON.parse(filterJson);
const search=await client.call('search_catalog',{query,filters,limit:10});
const ids=search.candidates.map(x=>x.id);
const cards = ids.length ? (await client.call('get_cards',{ids})).cards : [];
// Each file is the full input/output history returned by the MCP client.
await writeFile(new URL('./traces/'+turn+'.json',import.meta.url),JSON.stringify({turn,query,filters,trace},null,2)+'\n');
console.log(JSON.stringify({turn,cards:cards.map(c=>({id:c.id,title:c.title,kind:c.kind,year:c.year,genres:c.genres,description:c.description}))},null,2));

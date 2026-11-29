// MCP-only local harness. Use root server.mjs for the web application.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {createMcpHandler} from './mcp.mjs';
const fallback=new URL('../data/catalog.json',import.meta.url);
const cards=JSON.parse(await readFile(process.env.DEMO_CATALOG || fallback,'utf8'));
const readPublicJson=async file=>JSON.parse(await readFile(new URL('../data/'+file,import.meta.url),'utf8'));
const [watchCatalog,watchOffers]=process.env.DEMO_CATALOG?[[],[]]:await Promise.all(['watch-catalog.json','watch-offers.json'].map(readPublicJson));
const handle=createMcpHandler(cards,{watchCatalog,watchOffers});
const host='127.0.0.1',port=Number(process.env.PORT||8787);
const server=createServer(async (req,res)=>{
  try{
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(pathname!=='/mcp'&&pathname!=='/api/mcp'){res.writeHead(404).end();return;}
    const base='http://'+host+':'+server.address().port;
    const request=new Request(new URL(req.url,base),{method:req.method,headers:req.headers,...(['POST','PUT','PATCH'].includes(req.method)?{body:req,duplex:'half'}:{})});
    const out=await handle(request);
    res.writeHead(out.status,Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  }catch{res.writeHead(500).end('MCP service error');}
});
server.listen(port,host,()=>console.log('MCP http://'+host+':'+server.address().port+'/api/mcp'));

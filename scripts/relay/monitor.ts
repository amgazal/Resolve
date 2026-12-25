import {createServer} from "node:http";

// The only dynamic names originate from service code. IDs belong in structured logs.
export function monitor(component:"publisher"|"receiver", check:()=>Promise<boolean>,
  snapshot:()=>Promise<Record<string,number|string>>=async()=>({})) {
  const values=new Map<string,number>();
  const add=(metric:string,n=1)=>values.set(metric,(values.get(metric)??0)+n);
  const port=Number(process.env.RESOLVE_METRICS_PORT ?? (component==="publisher"?55881:55882));
  const server=createServer(async(req,res)=>{
    if(req.url==="/healthz"){res.writeHead(200).end();return;}
    try {
      if(req.url==="/readyz"){res.writeHead(await check()?200:503).end();return;}
      if(req.url!=="/metrics"){res.writeHead(404).end();return;}
      const metrics={...Object.fromEntries(values),...await snapshot()};
      const lines=Object.entries(metrics).map(([k,v])=>"resolve_relay_"+component+"_"+k+" "+Number(v));
      res.writeHead(200,{"Content-Type":"text/plain; version=0.0.4"}).end(lines.join("\n")+"\n");
    } catch {res.writeHead(503).end();}
  });
  if(!process.argv.includes("--once")) server.listen(port, process.argv.includes("--hosted") ? "::" : "127.0.0.1");
  return {add,close:()=>server.close()};
}

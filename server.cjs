const fs=require('node:fs'),path=require('node:path'),http=require('node:http')

const {randomUUID}=require('node:crypto')
const market=require('./market')
const dir=process.env.DATA_DIR||path.join(__dirname,'data')
fs.mkdirSync(dir,{recursive:true})
const file=path.join(dir,'bsc-state.json')
const {settings,defaults,migrateSettings,simulationStatus}=require('./engine')
const saved=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{}
const running=saved.running===true
const config=migrateSettings(saved.config||{})
const state={running,config,defaults,logs:[],networks:market.networks.map(n=>n[0]),sizes:market.sizes}
let worker,timer,revision=0
function clearResults(){
 Object.assign(state,{walletRoutes:[],feePrices:null,chains:[],lengths:{},winning:0,discovered:0,paths:0,seen:0,routes:[],quotes:0,positive:0,simulated:0,updated:null,issue:''})
}
function prune(){
 if(state.updated&&Date.now()-state.updated>45000){clearResults();state.phase='Refreshing'}
}
function snapshot(){
 prune()
 const now=Date.now()
 const routes=state.routes.map(q=>simulationStatus(q.simulation,now)==='expired'
  ?{...q,simulation:{...q.simulation,status:'expired',reason:'Expired. Wait for a fresh simulation.'}}:q)
 return {...state,routes,simulated:routes.filter(q=>q.simulation?.status==='passed').length}
}
function control(on){
 state.scanId=randomUUID()
 worker?.abort()
 clearTimeout(timer)
 clearResults()
 Object.assign(state,{running:on,phase:on?'Connecting':'Stopped',quotes:0,positive:0})
 fs.writeFileSync(file+'.tmp',JSON.stringify({running:on,config}))
 fs.renameSync(file+'.tmp',file)
 if(!on)return
 worker=new AbortController()
 const {signal}=worker
 const next=market.scan(signal,config)
 async function poll(){
  try{
   const version=revision
   const data=await (await next)()
   if(signal.aborted)return
   if(version!==revision){timer=setTimeout(poll,0);return}
   if(data.routes.length){
    state.logs.unshift(...data.routes.slice(0,5))
    state.logs.length=Math.min(state.logs.length,150)
   }
   Object.assign(state,data,{phase:data.chains.every(r=>r.error)?'Retrying':'Scanning'})
  }catch{
   if(signal.aborted)return
   clearResults()
   state.phase='Retrying'
  }
  timer=setTimeout(poll,config.interval*1000)
 }
 poll()
}
control(running)
const files={'/exact.js':'exact.js','/avalanche.json':'avalanche.json','/avalanche.js':'avalanche.js','/engine.js':'engine.js','/':'index.html','/console.js':'console.js','/style.css':'style.css','/brand.webp':'brand.webp'}
http.createServer(async(req,res)=>{
 const send=(status,data,type='application/json')=>{
  res.writeHead(status,{'Content-Type':type.startsWith('image/')?type:type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; connect-src 'self' https://api.avax.network; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",'Referrer-Policy':'no-referrer'})
  res.end(typeof data==='string'||Buffer.isBuffer(data)?data:JSON.stringify(data))
 }
 if(!['127.0.0.1:8794','localhost:8794'].includes(req.headers.host))return send(403,{error:'Use localhost:8794'})
 if(req.method==='GET'){
  if(req.url==='/run')return send(200,{tradingEnabled:process.env.AREION_LIVE==='1',scanId:state.scanId,running:state.running})
  if(req.url==='/ethers.js'){
   const vendor=path.join(__dirname,'public','ethers.umd.min.js.gz')
   if(!fs.existsSync(vendor))return send(404,{error:'Missing wallet library'})
   res.writeHead(200,{'Content-Type':'text/javascript','Content-Encoding':'gzip','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
   return res.end(fs.readFileSync(vendor))
  }
  if(req.url==='/health')return send(200,{phase:state.phase})
  if(req.url==='/api/state'||/^\/api\/state\?chain=\d+$/.test(req.url)){
   return send(200,snapshot())
  }
  if(Object.hasOwn(files,req.url)){
   const f=files[req.url]
   const src=path.join(__dirname,f==='engine.js'?'':'public',f)
   if(!fs.existsSync(src))return send(404,{error:'Missing asset'})
   return send(200,fs.readFileSync(src),f.endsWith('webp')?'image/webp':f.endsWith('.json')?'application/json':f.endsWith('.js')?'text/javascript':f.endsWith('css')?'text/css':'text/html')
  }
 }
 if(req.method==='POST'&&['/api/start','/api/stop','/api/settings'].includes(req.url)){
  if((req.headers.origin!=='http://'+req.headers.host&&(!process.env.PUBLIC_ORIGIN||req.headers.origin!==process.env.PUBLIC_ORIGIN))||req.headers['x-relay']!=='console')return send(403,{error:'Origin rejected'})
  if(req.url==='/api/settings'){
   try{
    let body=''
    for await(const part of req){body+=part;if(body.length>2048)return send(413,{error:'Too large'})}
    const value=settings(JSON.parse(body))
    fs.writeFileSync(file+'.tmp',JSON.stringify({running:state.running,config:value}))
    fs.renameSync(file+'.tmp',file)
    Object.assign(config,value)
    state.scanId=randomUUID()
    revision++
    state.logs=[]
    clearResults()
    state.phase=state.running?'Refreshing':'Stopped'
    return send(200,{config})
   }catch{return send(400,{error:'Check the settings and try again.'})}
  }
  const on=req.url.endsWith('start')
  if(on!==state.running)control(on)
  return send(200,{...snapshot(),chains:[]})
 }
 send(404,{error:'Not found'})
}).listen(8794,process.env.CONTAINER==='1'?'0.0.0.0':'127.0.0.1',()=>{
 console.log('areiōn · http://127.0.0.1:8794')

})

const fs=require('node:fs'),path=require('node:path'),http=require('node:http')

const market=require('./market')
const dir=process.env.DATA_DIR||path.join(__dirname,'data')
fs.mkdirSync(dir,{recursive:true})
const file=path.join(dir,'bsc-state.json')
const running=fs.existsSync(file)&&JSON.parse(fs.readFileSync(file,'utf8')).running===true
const state={running,networks:market.networks.map(n=>n[0]),sizes:market.sizes}
let worker,timer
function clearResults(){
 Object.assign(state,{chains:[],paths:0,seen:0,routes:[],quotes:0,positive:0,bridges:0,updated:null,issue:''})
}
function prune(){
 if(state.updated&&Date.now()-state.updated>45000){clearResults();state.phase='Refreshing'}
}
function control(on){
 worker?.abort()
 clearTimeout(timer)
 clearResults()
 Object.assign(state,{running:on,phase:on?'Connecting':'Stopped',quotes:0,positive:0})
 fs.writeFileSync(file+'.tmp',JSON.stringify({running:on}))
 fs.renameSync(file+'.tmp',file)
 if(!on)return
 worker=new AbortController()
 const {signal}=worker
 const next=market.scan(signal)
 async function poll(){
  try{
   const data=await (await next)()
   if(signal.aborted)return
   Object.assign(state,data,{phase:data.chains.every(r=>r.error)?'Retrying':'Scanning'})
  }catch{
   if(signal.aborted)return
   clearResults()
   state.phase='Retrying'
  }
  timer=setTimeout(poll,7500)
 }
 poll()
}
control(running)
const files={'/engine.js':'engine.js','/':'index.html','/console.js':'console.js','/style.css':'style.css'}
http.createServer((req,res)=>{
 const send=(status,data,type='application/json')=>{
  res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",'Referrer-Policy':'no-referrer'})
  res.end(typeof data==='string'?data:JSON.stringify(data))
 }
 if(!['127.0.0.1:8794','localhost:8794'].includes(req.headers.host))return send(403,{error:'Use localhost:8794'})
 if(req.method==='GET'){
  if(req.url==='/health')return send(200,{phase:state.phase})
  if(req.url==='/api/state'||/^\/api\/state\?chain=\d+$/.test(req.url)){
   prune()
   const id=Number(req.url.split('=')[1])
   return send(200,{...state,chains:state.chains.map(({graph,...r})=>r.chain===id?{...r,graph}:r)})
  }
  if(Object.hasOwn(files,req.url)){
   const f=files[req.url]
   return send(200,fs.readFileSync(path.join(__dirname,f==='engine.js'?'':'public',f),'utf8'),f.endsWith('js')?'text/javascript':f.endsWith('css')?'text/css':'text/html')
  }
 }
 if(req.method==='POST'&&['/api/start','/api/stop'].includes(req.url)){
  if((req.headers.origin!=='http://'+req.headers.host&&(!process.env.PUBLIC_ORIGIN||req.headers.origin!==process.env.PUBLIC_ORIGIN))||req.headers['x-relay']!=='console')return send(403,{error:'Origin rejected'})
  const on=req.url.endsWith('start')
  if(on!==state.running)control(on)
  return send(200,{...state,chains:[]})
 }
 send(404,{error:'Not found'})
}).listen(8794,process.env.CONTAINER==='1'?'0.0.0.0':'127.0.0.1',()=>{
 console.log('areiōn · http://127.0.0.1:8794')

})

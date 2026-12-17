const fs=require('node:fs'),path=require('node:path'),http=require('node:http')
const {rank,choose,unit}=require('./engine')
const market=require('./market')
const dir=process.env.DATA_DIR||path.join(__dirname,'data')
fs.mkdirSync(dir,{recursive:true})
const file=path.join(dir,'state.json')
const initial=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{running:false,events:[],points:[],quotes:0}
const totals=initial.totals||{blocks:0,wide:0,positive:0,strict:0,verified:0}
const state={...initial,totals,phase:'Stopped',routes:[],pools:[],message:'Start the scanner to read Gnosis markets.'}
function save(){
 const {running,events,points,quotes}=state
 fs.writeFileSync(file+'.tmp',JSON.stringify({running,events,points,quotes,totals}))
 fs.renameSync(file+'.tmp',file)
}
function event(type,detail){
 state.events.unshift({time:Date.now(),type,detail})
 state.events.length=Math.min(400,state.events.length)
 save()
}
const value=n=>Number(n)/1e18
function summary(r,streak){
 return {label:r.label,venues:r.route.map(p=>p.dex),ids:r.route.map(p=>p.id),input:value(r.start),output:value(r.out),net:value(r.net),gas:value(r.gas),streak}
}
let epoch=0,timer
function control(on,boot=false){
 clearTimeout(timer)
 const id=++epoch
 Object.assign(state,{running:on,phase:on?'Connecting':'Stopped',message:on?'Reading pool reserves…':'Scanner stopped. No wallet actions pending.',routes:[],pools:[],block:null,gas:null,updated:null,coverage:null,signal:null})
 event(on?'Start':'Stop',boot?'Worker restarted':on?'Monitoring requested':'Monitoring paused')
 if(!on)return
 let prev=0,streak=new Map()
 async function tick(){
  let delay=1800
  try{
   const snap=await market.snapshot()
   if(id!==epoch)return
   if(snap.block>prev){
    const rows=rank(snap.pools,snap.gas)
    const next=new Map()
    const routes=rows.map(r=>{
     const k=r.key+'@'+r.start,last=streak.get(k)
     const repeat=last&&snap.block===prev+1&&r.net*5n>=last.net*4n&&r.net*4n<=last.net*5n
     const n=r.net>=unit/200n?(repeat?last.n+1:1):0
     if(n)next.set(k,{net:r.net,n})
     return summary(r,n)
    })
    const candidate=choose(rows.filter((_,i)=>routes[i].streak>=3))[0]
    const checked=candidate?await market.verify(snap,candidate):null
    if(id!==epoch)return
    streak=next;prev=snap.block
    const signal=checked?summary(checked,3):null
    const message=signal?'Independent check passed. Paper observation only.':next.size?'Checking stability over three blocks.':rows.length?'No route clears the estimated net minimum.':'No eligible cycle across these pools.'
    const observed=snap.observed||snap.pools
    const live=new Map(observed.map(p=>[p.id,p]))
    const pools=(snap.all||market.registry()).map(p=>{
     const q=live.get(p.id),eligible=snap.pools.some(v=>v.id===p.id)
     const reason=!q?'No reserves':!q.supported?'Monitor only':!q.fresh?'Metadata pending':!q.x||!q.y?'Empty':p.depth<10000?'Low liquidity':p.volume<1000?'Low volume':'Eligible'
     return {id:p.id,dex:p.dex,pair:[p.a,p.b].map(k=>p.names?.[k]||k).join(' / '),depth:p.depth,volume:p.volume,eligible,reason}
    })
    const wide=rank(observed,snap.gas,true)
    const coverage={discovered:snap.discovered||pools.length,monitored:observed.length,venues:new Set(observed.map(p=>p.dex)).size,priced:observed.filter(p=>p.supported).length,wide:wide.length,widePaths:new Set(wide.map(r=>r.key)).size,widePositive:wide.filter(r=>r.net>0n).length,strictPaths:new Set(rows.map(r=>r.key)).size,positive:rows.filter(r=>r.net>0n).length,warning:snap.warning||''}
    totals.blocks++;totals.wide+=wide.length;totals.strict+=rows.length;totals.positive+=coverage.positive
    if(signal)totals.verified++
    Object.assign(state,{phase:'Scanning',coverage,message,signal,pools,routes,block:snap.block,gas:Number(snap.gas)/1e9,updated:Date.now(),quotes:state.quotes+rows.length})
    if(rows.length)state.points.push({time:state.updated,net:routes[0].net})
    state.points=state.points.slice(-120)
    event(signal?'Verified quote':'Block',snap.block+' · '+wide.length+' screened · '+rows.length+' eligible · '+coverage.positive+' positive · '+message)
   }
  }catch(err){
   if(id!==epoch)return
   streak.clear();prev=0;delay=15000
   Object.assign(state,{phase:'Retrying',message:'Market data unavailable. Retrying in 15 seconds.',coverage:null,signal:null,routes:[],pools:[],block:null,gas:null})
   event('Data error',String(err.message).slice(0,180))
  }
  if(id===epoch)timer=setTimeout(tick,delay)
 }
 tick()
}
const files={'/':'index.html','/console.js':'console.js','/style.css':'style.css'}
http.createServer((req,res)=>{
 const send=(status,data,type='application/json')=>{
  res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",'Referrer-Policy':'no-referrer'})
  res.end(typeof data==='string'?data:JSON.stringify(data))
 }
 if(!['127.0.0.1:8794','localhost:8794'].includes(req.headers.host))return send(403,{error:'Use localhost:8794'})
 if(req.method==='GET'){
  if(req.url==='/health')return send(200,{phase:state.phase})
  if(req.url==='/api/state')return send(200,state)
  if(Object.hasOwn(files,req.url)){
   const f=files[req.url]
   return send(200,fs.readFileSync(path.join(__dirname,'public',f),'utf8'),f.endsWith('js')?'text/javascript':f.endsWith('css')?'text/css':'text/html')
  }
 }
 if(req.method==='POST'&&['/api/start','/api/stop'].includes(req.url)){
  if(req.headers.origin!=='http://'+req.headers.host||req.headers['x-relay']!=='console')return send(403,{error:'Origin rejected'})
  const on=req.url.endsWith('start')
  if(on!==state.running)control(on)
  return send(200,state)
 }
 send(404,{error:'Not found'})
}).listen(8794,process.env.CONTAINER==='1'?'0.0.0.0':'127.0.0.1',()=>{
 console.log('Relay · http://127.0.0.1:8794')
 if(initial.running)control(true,true)
})

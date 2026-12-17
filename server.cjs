const fs=require('node:fs'),path=require('node:path'),http=require('node:http')
const {rank,anchor,unit}=require('./engine')
const market=require('./market')
const dir=process.env.DATA_DIR||path.join(__dirname,'data')
fs.mkdirSync(dir,{recursive:true})
const file=path.join(dir,'bsc-state.json')
const initial=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{running:fs.existsSync(path.join(dir,'state.json'))&&JSON.parse(fs.readFileSync(path.join(dir,'state.json'),'utf8')).running,events:[],points:[],quotes:0}
if(initial.scope!=='small-cap-v1')Object.assign(initial,{events:[],points:[],quotes:0,totals:null})
const totals=initial.totals||{blocks:0,wide:0,positive:0,strict:0,verified:0}
const state={...initial,totals,phase:'Stopped',routes:[],pools:[],message:'Start the scanner to read BNB Chain markets.'}
function save(){
 const {running,events,points,quotes}=state
 fs.writeFileSync(file+'.tmp',JSON.stringify({running,events,points,quotes,totals,scope:'small-cap-v1'}))
 fs.renameSync(file+'.tmp',file)
}
function event(type,detail){
 state.events.unshift({time:Date.now(),type,detail})
 state.events.length=Math.min(400,state.events.length)
 save()
}
const value=n=>Number(n)/1e18
function summary(r,streak){
 return {direct:r.direct,label:r.label,venues:r.route.map(p=>p.dex),ids:r.route.map(p=>p.id),input:value(r.start),output:value(r.out),net:value(r.net),gas:value(r.gas),streak}
}
let epoch=0,timer
function control(on,boot=false){
 clearTimeout(timer)
 const id=++epoch
 Object.assign(state,{running:on,phase:on?'Connecting':'Stopped',message:on?'Reading pool reserves…':'Scanner stopped. No wallet actions pending.',routes:[],pools:[],block:null,gas:null,updated:null,coverage:null,signal:null,simulation:null})
 event(on?'Start':'Stop',boot?'Worker restarted':on?'Monitoring requested':'Monitoring paused')
 if(!on)return
 let prev=0,nextProbe=0
 async function tick(){
  let delay=2200
  try{
   const snap=await market.snapshot()
   if(id!==epoch)return
   if(snap.block>prev){
    const stats={}
    const rows=rank(snap.pools,snap.gas,snap.bnbPrice,stats)
    let checked=null,warning=snap.warning
    if(rows[0]?.net>=unit/200n){
     try{checked=await market.verify(snap,rows[0])}catch(e){warning='Independent check failed: '+e.message}
    }
    if(id!==epoch)return
    let simulation=null
    if(rows.length&&(checked||Date.now()>=nextProbe)){
     nextProbe=Date.now()+60000
     const row=checked||rows[0]
     try{
      const outcome=await market.simulate(snap,row)
      if(id!==epoch)return
      simulation={...outcome,block:snap.block,label:row.label,amount:value(row.start),passed:!!checked&&outcome.net>=0.005,ok:true}
     }catch(e){
      if(id!==epoch)return
      simulation={block:snap.block,ok:false,reason:e.message.slice(0,110)}
     }
    }
    prev=snap.block
    const routes=rows.map(r=>summary(r,r===rows[0]&&checked?3:r.net>=unit/200n?1:0))
    const signal=simulation?.passed?{...summary(checked,3),net:simulation.net}:null
    const message=!snap.pools.length?'No pools currently pass all small-coin filters. Discovery continues.':signal?'Three blocks and swap simulation passed. Paper only.':checked?'Price check passed but simulation did not clear the floor.':warning|| (stats.qualified?'Best quote failed stability or freshness.':rows.length?'No route clears the estimated net minimum.':'No eligible cycle across these pools.')
    const pools=snap.pools.map(p=>({id:p.id,dex:p.dex,pair:p.names[p.a]+' / '+p.names[p.b],depth:p.depth,volume:p.volume,eligible:true,fee:p.ppm/10000,shared:p.shared,used:stats.used.has(p.id)}))
    const coverage={breakdown:snap.breakdown,rankedAt:snap.rankedAt,smallUsed:snap.pools.filter(p=>!anchor(p)&&stats.used.has(p.id)).length,refined:stats.refined,marketCount:snap.marketCount,crossPairs:snap.crossPairs,discovered:snap.discovered,monitored:pools.length,venues:new Set(pools.map(p=>p.dex.replace(/ V[23]$/,""))).size,small:snap.pools.filter(p=>!anchor(p)).length,participating:stats.used.size,paths:stats.paths,strict:stats.quotes,positive:stats.positive,smallPaths:stats.smallPaths,smallerOnly:stats.smallerOnly,smallerPositive:stats.smallerPositive,qualified:stats.qualified,warning}
    totals.blocks++;totals.strict+=stats.quotes;totals.positive+=stats.positive
    if(signal)totals.verified++
    if(simulation)event('Simulation',simulation.block+' · '+(simulation.ok?simulation.label+' · '+simulation.net.toFixed(6)+' USDT net · '+simulation.gasUnits+' swap gas':simulation.reason))
    Object.assign(state,{phase:'Scanning',simulation:simulation||state.simulation,coverage,message,signal,pools,routes,block:snap.block,gas:Number(snap.gas)/1e9,updated:Date.now(),quotes:state.quotes+stats.quotes})
    if(rows.length)state.points.push({time:state.updated,net:routes[0].net})
    state.points=state.points.slice(-120)
    event(signal?'Simulated signal':'Block',snap.block+' · '+stats.quotes+' quotes · '+coverage.positive+' positive · '+(signal?signal.label+' · '+signal.net.toFixed(6)+' USDT · ':'')+message)
   }
  }catch(err){
   if(id!==epoch)return
   prev=0;delay=15000
   Object.assign(state,{phase:'Retrying',message:'Market data unavailable. Retrying in 15 seconds.',coverage:null,signal:null,simulation:null,routes:[],pools:[],block:null,gas:null})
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
  if((req.headers.origin!=='http://'+req.headers.host&&(!process.env.PUBLIC_ORIGIN||req.headers.origin!==process.env.PUBLIC_ORIGIN))||req.headers['x-relay']!=='console')return send(403,{error:'Origin rejected'})
  const on=req.url.endsWith('start')
  if(on!==state.running)control(on)
  return send(200,state)
 }
 send(404,{error:'Not found'})
}).listen(8794,process.env.CONTAINER==='1'?'0.0.0.0':'127.0.0.1',()=>{
 console.log('areiōn · http://127.0.0.1:8794')
 if(initial.running)control(true,true)
})

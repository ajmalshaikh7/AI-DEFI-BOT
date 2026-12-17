const assert=require('node:assert/strict')
const {rank,base,unit,quote}=require('./engine')
function fixture(){
 const pool=(id,dex,a,b,y)=>({id,dex,a,b,x:100000n*unit,y:BigInt(y)*unit,volume:1000,depth:10000,fresh:true,supported:true,ppm:2500,names:{[base]:'USDT',X:'X',Y:'Y'}})
 return [pool(1,'Pancake V2',base,'X',100000),pool(2,'ApeSwap','X','Y',105000),pool(3,'Pancake V2','Y',base,100000)]
}
const stats={}
const rows=rank(fixture(),1000000n,400n*unit,stats)
assert.equal(rows[0].start,49n*unit/10n)
assert.equal(stats.quotes,10)
assert.equal(stats.paths,2)
assert(rows.every(r=>r.direct&&r.route[1].dex==='ApeSwap'))
for(const patch of [{volume:999},{depth:9999},{fresh:false},{supported:false},{dex:'Pancake V2'},{ppm:null}]){
 const ps=fixture();Object.assign(ps[1],patch)
 assert.equal(rank(ps,0n,unit).length,0)
}
const mixed=fixture()
mixed[1].b='Z'
mixed.splice(2,0,{...mixed[1],id:4,dex:'Pancake V3',a:'Z',b:'Y'})
assert.equal(rank(mixed,0n,unit).length,0)
mixed[2].dex='Biswap'
assert.equal(rank(mixed,0n,unit).length,2)
const {bnb}=require('./engine')
const long=fixture()
long.splice(1,1,...['X','A','B',bnb,'C','D'].map((a,i)=>({...fixture()[1],a,b:['A','B',bnb,'C','D','Y'][i],id:10+i})))
const metrics={}
assert.equal(rank(long,0n,unit,metrics)[0].route.length,8)
assert.equal(metrics.lengths[8],2)
assert.equal(rank(long.map((p,i)=>i===4?{...p,dex:'Pancake V2'}:p),0n,unit).length,0)
const loop=fixture()
loop[0].b=bnb
loop[1].a=bnb
loop[2].a=bnb
loop.splice(2,0,{...loop[1],id:4,dex:'Biswap'})
assert(rank(loop,0n,unit).some(r=>r.route.length===4))
loop[2].id=loop[1].id
assert.equal(rank(loop,0n,unit).length,0)
const bad=fixture();bad[0].dex='BabySwap'
assert.equal(rank(bad,0n,unit).length,0)
assert(rank(fixture(),100000000000n,400n*unit)[0].net<0n)
const v3={v3:true,x:(1n<<96n)*1001n/1000n,y:100000n*unit,ppm:500,spacing:50,tick:19}
assert(quote(v3,true,unit)>unit)
assert(quote(v3,false,unit)<unit)
assert.equal(quote(v3,true,10000n*unit),0n)
assert(new Set(require('./seed.json').pools).size>=100)
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
process.env.DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'relay-check-'))
const disk=()=>JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR,'bsc-state.json')))
function read(){
 let json
 handler({method:'GET',url:'/api/state',headers:{host:'127.0.0.1:8794'}},{writeHead(){},end(s){json=s}})
 return JSON.parse(json)
}
const market=require('./market')
let i=0,verified=0,handler,callback
const clean={buy_tax:'0',sell_tax:'0',is_honeypot:'0',is_open_source:'1',cannot_buy:'0',is_blacklisted:'0',transfer_pausable:'0',owner_change_balance:'0',slippage_modifiable:'0',hidden_owner:'0',can_take_back_ownership:'0',selfdestruct:'0',personal_slippage_modifiable:'0',is_proxy:'0',is_mintable:'0'}
assert(market.clears(clean))
assert.match(market.securityReason({...clean,is_mintable:'1'},'CEEK'),/is_mintable/)
assert.match(market.securityReason({...clean,is_proxy:'1',selfdestruct:undefined}),/is_proxy/)
assert.match(market.securityReason({...clean,selfdestruct:undefined}),/Unknown/)
assert.match(market.securityReason(null),/unavailable/)
assert.equal(market.securityReason({...clean,is_mintable:'1'},bnb),'')
for(const patch of [{is_mintable:'1'},{is_proxy:'1'},{selfdestruct:undefined},{sell_tax:'0.01'}])assert(!market.clears({...clean,...patch}))
const now=Date.now(),ranks={at:now,coins:['aaa'],venues:['large']}
const meta={cap:3000000,change:-3},caps=new Map([['X',meta],['Y',meta]])
const small={...fixture()[1],created:now-31*86400000}
const filter=(p=small,data=caps,r=ranks)=>market.policy(p,data,r,now)
assert.equal(filter(),'')
assert.equal(filter({...small,b:bnb}),'')
const impostor='0x0efb5fd2402a0967b92551d6af54de148504a115'
assert.equal(filter({...small,b:impostor,names:{X:'X',[impostor]:'WBNB·0efb'}},new Map([...caps,[impostor,meta]])),'Major or excluded coin')
assert.equal(filter({...small,a:base,b:bnb,dex:'Pancake V2'}),'')
for(const symbol of ['BTCB','WBNB','ETH','AAA'])assert(filter({...small,names:{X:symbol,Y:'Y'}}))
assert(filter({...small,dex:'Large'}))
assert(filter({...small,created:now}))
assert(filter(small,new Map()))
assert(filter(small,caps,null))
assert(filter(small,caps,{...ranks,at:now-3700000}))
for(const m of [{cap:100000001},{change:11},{change:-11}])assert(filter(small,new Map([...caps,['X',{...meta,...m}]])))
assert(!market.clears({buy_tax:'0.02',sell_tax:'0',is_honeypot:'0',is_open_source:'1'}))
assert(!market.clears({}))
assert(rows.every(r=>r.start>=unit/2n&&r.start<=49n*unit/10n))
market.snapshot=async()=>({hash:'mock'+i,block:++i,pools:fixture(),gas:1000000n,bnbPrice:400n*unit})
market.verify=async(_,r)=>{verified++;return r}
market.simulate=async()=>({net:verified>2?0.02:-0.01,gasUnits:320000})
require('node:http').createServer=fn=>({listen(port,host,ready){handler=fn;ready()}})
market.follow=fn=>{callback=fn;fn();return ()=>{}}
require('./server.cjs')
function post(action,origin='http://127.0.0.1:8794'){
 let status
 handler({method:'POST',url:'/api/'+action,headers:{host:'127.0.0.1:8794',origin,'x-relay':'console'}},{writeHead(n){status=n},end(){}})
 return status
}
async function test(){
 const originalFetch=global.fetch
 let pendingPage=true
 global.fetch=async url=>{
  if(url.includes('/dexes?'))return {ok:true,json:async()=>({data:[{id:'apeswap_bsc'},{id:'pancakeswap_v2'},{id:'swych'}]})}
  if(url.includes('apeswap_bsc')&&pendingPage){pendingPage=false;return {ok:false,status:429}}
  return {ok:true,json:async()=>({data:[]})}
 }
 await assert.rejects(market.discoverVenue(),/429/)
 const first=await market.discoverVenue()
 assert.equal(first.venues,2)
 assert.equal(first.checked,1)
 assert.equal(first.remaining,1)
 const retried=await market.discoverVenue()
 assert.equal(retried.checked,2)
 assert.equal(retried.remaining,0)
 global.fetch=originalFetch
 const flush=()=>new Promise(r=>setImmediate(r))
 assert.equal(post('start','https://example.org'),403)
 assert.equal(post('start'),200)
 await flush();await callback()
 assert.equal(verified,2)
 assert.equal(read().totals.verified,0)
 await callback()
 assert.equal(verified,3)
 assert.equal(read().events[0].type,'Simulated signal')
 await callback()
 assert.equal(read().totals.verified,1)
 assert.equal(read().signals,undefined)
 for(let j=0;j<45;j++)await callback()
 assert.equal(read().totals.verified,1)
 assert(read().events.length<=12)
 assert(read().points.length<=30)
 assert.deepEqual(disk(),{running:true})
 const pending=callback()
 assert.equal(post('stop'),200)
 await pending
 assert.equal(read().running,false)
 assert.deepEqual(disk(),{running:false})
 assert.equal(read().points.length,0)
 assert.equal(read().signal,null)
 assert.equal(read().events[0].type,'Stop')
 console.log('Scanner thresholds, verification, origin protection, memory bounds, minimal switch persistence and in-flight stop passed')
 fs.unlinkSync(path.join(process.env.DATA_DIR,'bsc-state.json'))
 fs.rmdirSync(process.env.DATA_DIR)
}
test().catch(e=>{console.error(e);process.exitCode=1})

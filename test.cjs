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
const read=()=>JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR,'bsc-state.json')))
const market=require('./market')
let i=0,verified=0,handler,callback
assert(market.clears({buy_tax:'0',sell_tax:'0',is_honeypot:'0',is_open_source:'1'}))
assert(!market.clears({buy_tax:'0.02',sell_tax:'0',is_honeypot:'0',is_open_source:'1'}))
assert(!market.clears({}))
assert(rows.every(r=>r.start>=unit/2n&&r.start<=49n*unit/10n))
market.snapshot=async()=>({block:++i,pools:fixture(),gas:1000000n,bnbPrice:400n*unit})
market.verify=async(_,r)=>{verified++;return r}
market.simulate=async()=>({net:verified>2?0.02:-0.01,gasUnits:320000})
require('node:http').createServer=fn=>({listen(port,host,ready){handler=fn;ready()}})
global.setTimeout=fn=>callback=fn
require('./server.cjs')
function post(action,origin='http://127.0.0.1:8794'){
 let status
 handler({method:'POST',url:'/api/'+action,headers:{host:'127.0.0.1:8794',origin,'x-relay':'console'}},{writeHead(n){status=n},end(){}})
 return status
}
async function test(){
 const flush=()=>new Promise(r=>setImmediate(r))
 assert.equal(post('start','https://example.org'),403)
 assert.equal(post('start'),200)
 await flush();await callback()
 assert.equal(verified,2)
 assert.equal(read().totals.verified,0)
 await callback()
 assert.equal(verified,3)
 assert.equal(read().events[0].type,'Simulated signal')
 const pending=callback()
 assert.equal(post('stop'),200)
 await pending
 assert.equal(read().running,false)
 assert.equal(read().events[0].type,'Stop')
 console.log('Scanner thresholds, verification, origin protection, persistence and in-flight stop passed')
 fs.unlinkSync(path.join(process.env.DATA_DIR,'bsc-state.json'))
 fs.rmdirSync(process.env.DATA_DIR)
}
test().catch(e=>{console.error(e);process.exitCode=1})

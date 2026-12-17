const assert=require('node:assert/strict')
const {rank,choose,fixture,unit}=require('./engine')
const rows=rank(fixture(),1000000000n)
assert.equal(choose(rows)[0].start,49n*unit/10n)
assert.equal(choose(rank(fixture(),10000000000000n)).length,0)
assert.equal(choose(rank(fixture().map(p=>({...p,volume:999})),0n)).length,0)
const thin=fixture().map(p=>({...p,depth:100}))
assert.equal(rank(thin,0n).length,0)
assert(rank(thin,0n,true).length>0)
assert.equal(rank(thin.map(p=>({...p,supported:false})),0n,true).length,0)
const parallel=fixture().slice(0,2)
assert(rank(parallel,0n)[0].net>rank(parallel.map(p=>({...p,fee:100})),0n)[0].net)
const seed=require('./seed.json')
assert(new Set(seed.map(p=>p[1])).size>=100)
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
process.env.DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'relay-check-'))
const read=()=>JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR,'state.json')))
const market=require('./market')
let i=0,verified=0,handler,callback
market.registry=()=>fixture()
market.snapshot=async()=>({block:++i,pools:fixture(),gas:1000000000n})
market.verify=async(_,r)=>{verified++;return r}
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
 assert.equal(verified,0)
 await callback()
 assert.equal(verified,1)
 assert.equal(read().events[0].type,'Verified quote')
 const pending=callback()
 assert.equal(post('stop'),200)
 await pending
 assert.equal(read().running,false)
 assert.equal(read().events[0].type,'Stop')
 console.log('Scanner thresholds, verification, origin protection, persistence and in-flight stop passed')
 fs.unlinkSync(path.join(process.env.DATA_DIR,'state.json'))
 fs.rmdirSync(process.env.DATA_DIR)
}
test().catch(e=>{console.error(e);process.exitCode=1})

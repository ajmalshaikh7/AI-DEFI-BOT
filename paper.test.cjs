const assert=require('node:assert/strict')
const {league,search,kind,verify,sizes}=require('./public/paper.cjs')
const {USDC,defaults}=require('./engine')
const chain=43114,now=Date.now(),u=USDC[chain]
const token=id=>({id,chain,price:1,dec:6,symbol:id===u?'USDC':'X'})
const edge=(a,b,pool,major=false)=>({a:token(a),b:token(b),pool,major,dexId:'pangolin',gas:1e-9,
 liquidityUsd:20000,depth:5000,rate:b===u?1.04:1,observedAt:now})
const market={chain,name:'Avalanche',feePrices:{},rpc:'unused'}
const edges=[edge(u,'1','a'),edge('1',u,'b'),edge('1','2','c'),edge('2',u,'d'),edge(u,'1','e',true)]
const groups=[{market,edges}]
const signal=new AbortController().signal
async function main(){
 assert.equal(kind({dexId:'traderjoe_v2_1'}),2)
 assert.equal(kind({dexId:'uniswap_v4'}),-1)
 const long=Array.from({length:8},(_,i)=>edge(i?String(i):u,i===7?u:String(i+1),String(i),i===0))
 let count=0
 search(long,1,(p,w)=>{assert(w);assert.equal(p.length,8);count++})
 assert.equal(count,1)
 const run=league(async q=>({net:q.path.length===2?-.01:.01}))
 const {rows}=await run(groups,1,defaults,signal)
 assert.deepEqual(rows.map(r=>r.paths),[1,2,2])
 assert.deepEqual(rows.map(r=>r.quotes),[1,2*sizes.length,2*sizes.length])
 assert.equal(rows[0].trial.input,10)
 assert(rows[2].trial.pools.includes('e'))
 assert.equal(rows[0].verified,1)
 assert.equal((await run(groups,3,defaults,signal)).rows[0].verified,1)
 const failed=await league(async()=>{throw Error('RPC disagreement')})(groups,1,defaults,signal)
 assert(failed.rows.every(r=>!r.verified&&!r.checked&&r.calls===1))
 const stale=await run([{market,edges:edges.map(e=>({...e,observedAt:0}))}],5,defaults,signal)
 assert(stale.rows.every(r=>r.ready===0))
 await assert.rejects(verify({market:{chain:25},path:edges},signal),/No second/)
 console.log('Paper strategies, venue isolation, size grid, expiry and unique verified counts passed')
}
main().catch(e=>{console.error(e);process.exitCode=1})

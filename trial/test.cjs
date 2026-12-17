const assert=require('node:assert/strict')
const {rank,choose,fixture,unit}=require('./engine.js')
const p=fixture(),rows=rank(p,1000000000n),best=choose(rows)[0]
assert.equal(best.start,49n*unit/10n)
assert.equal(best.route.length,2)
assert(rows.some(r=>r.route.length===3))
assert.equal(choose(rows,new Set(rows.map(r=>r.key))).length,0)
assert.equal(choose(rank(p,10n**13n)).length,0)
for(const patch of [{depth:9999},{volume:999},{x:10000n*unit}]){
 assert.equal(choose(rank([p[0],{...p[1],...patch}],0n)).length,0)
}
const half={...best,start:unit/2n}
assert.equal(choose(Array(20).fill(half)).length,1)
assert.equal(choose(Array.from({length:20},(_,i)=>({...half,route:[{id:i}]}))).length,9)
console.log('Passed • simulated net',Number(best.net)/1e18)

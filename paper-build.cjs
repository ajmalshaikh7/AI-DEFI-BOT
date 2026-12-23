const fs=require('node:fs'),solc=require('solc')
const input={language:'Solidity',sources:{'Paper.sol':{content:fs.readFileSync('contracts/Paper.sol','utf8')}},
 settings:{viaIR:true,optimizer:{enabled:true,runs:200},evmVersion:'paris',outputSelection:{'*':{'*':['abi','evm.deployedBytecode.object']}}}}
const result=JSON.parse(solc.compile(JSON.stringify(input)))
if(!result.contracts)throw Error(JSON.stringify(result.errors))
const c=result.contracts['Paper.sol'].Paper
const file='public/paper.json',data=JSON.stringify({abi:c.abi,code:'0x'+c.evm.deployedBytecode.object})
if(process.argv.includes('--write'))fs.writeFileSync(file,data+'\n')
else require('node:assert/strict').equal(fs.readFileSync(file,'utf8').trim(),data)

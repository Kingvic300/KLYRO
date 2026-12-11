// Rebuild KlyroPaymaster.json. Needs: npm i --no-save @account-abstraction/contracts@0.6.0 @openzeppelin/contracts@4.9.6 solc@0.8.23 (run from a folder with those in node_modules).
const solc=require('solc'),fs=require('fs'),path=require('path')
const input={language:'Solidity',sources:{'KlyroPaymaster.sol':{content:fs.readFileSync(path.join(__dirname,'KlyroPaymaster.sol'),'utf8')}},settings:{optimizer:{enabled:true,runs:1000000},evmVersion:'paris',outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}}
const imp=(p)=>{for(const b of ['node_modules/'])try{return{contents:fs.readFileSync(path.join(b,p),'utf8')}}catch{}return{error:'nf '+p}}
const out=JSON.parse(solc.compile(JSON.stringify(input),{import:imp}))
for(const e of out.errors||[]) if(e.severity==='error'){console.error(e.formattedMessage);process.exit(1)}
const c=out.contracts['KlyroPaymaster.sol'].KlyroPaymaster
fs.writeFileSync(path.join(__dirname,'KlyroPaymaster.json'),JSON.stringify({abi:c.abi,bytecode:'0x'+c.evm.bytecode.object},null,1))
console.log('bytes',c.evm.bytecode.object.length/2, 'solc', solc.version())

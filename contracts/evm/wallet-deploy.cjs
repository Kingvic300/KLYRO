/**
 * Puts KlyroSmartWallet's code on a TEST network, at an address that depends only on the code. Dry run unless --send.
 *   KEY=0x… node wallet-deploy.cjs [--send]        (after wallet-compile.cjs and both tests, in the same folder)
 * Nothing uses it until a wallet's own passkey upgrades to it.
 */
const {ethers}=require('ethers'),fs=require('fs')
const NETS={84532:'https://sepolia.basescan.org',11155111:'https://sepolia.etherscan.io'}
const CREATE2='0x4e59b44847b379578588920cA78FbF26c0B4956C',SALT=ethers.ZeroHash
;(async()=>{
const p=new ethers.JsonRpcProvider(process.env.RPC||'https://sepolia.base.org'),id=Number((await p.getNetwork()).chainId)
if(!NETS[id])throw Error('This is for test networks only, not chain '+id)
const k=new ethers.Wallet(process.env.KEY,p),c=JSON.parse(fs.readFileSync('out.json')),code='0x'+c.evm.bytecode.object
const at=ethers.getCreate2Address(CREATE2,SALT,ethers.keccak256(code)),data=ethers.concat([SALT,code])
const gas=await p.estimateGas({to:CREATE2,data}),fee=await p.getFeeData(),held=await p.getBalance(k.address),need=gas*fee.maxFeePerGas
console.log(`chain ${id}\nfrom ${k.address}, holds ${ethers.formatEther(held)} ETH\ncontract ${at}\ngas ${gas}, at most ${ethers.formatEther(need)} ETH`)
if((await p.getCode(at))!=='0x')return console.log('already there')
if(!process.argv.includes('--send'))return console.log('dry run: add --send')
if(held<need)throw Error('Not enough test ETH')
const t=await k.sendTransaction({to:CREATE2,data,gasLimit:gas*12n/10n});console.log(`${NETS[id]}/tx/${t.hash}`);await t.wait()
const live=await p.getCode(at);if(live==='0x')throw Error('Nothing was deployed')
// The compiled code has blanks where its own address and constants go, so compare the length.
console.log((live.length-2)/2===c.evm.deployedBytecode.object.length/2?'deployed, size matches':'DEPLOYED CODE DIFFERS')
})().catch(e=>{console.log('FAIL',e.shortMessage||e.message);process.exit(1)})

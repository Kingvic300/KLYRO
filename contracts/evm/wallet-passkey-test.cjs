/**
 * KlyroSmartWallet the way Klyro uses it: a wallet made by Coinbase's live factory, owned by passkeys, sending through
 * EntryPoint v0.6, then upgraded in place. The live contracts' code is read from Base Sepolia and placed on two local chains.
 */
const ganache=require('ganache'),{ethers}=require('ethers'),fs=require('fs'),assert=require('assert'),crypto=require('crypto')
const A=JSON.parse(fs.readFileSync('all.json')), C=ethers.AbiCoder.defaultAbiCoder(), Z=ethers.ZeroAddress, E=ethers.parseEther
const RPC=process.env.RPC||'https://sepolia.base.org'
const EP='0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789', MAKER='0x7fc98430eaedbb6070b35b39d798725049088348'
const FACTORY='0x0BA5ED0c6AA8c49038F819E587E2633c4A9F428a', LIVE='0x000100abaad02f1cfc8bbe32bd5a564817339e72'
const OP='(address sender,uint256 nonce,bytes initCode,bytes callData,uint256 callGasLimit,uint256 verificationGasLimit,uint256 preVerificationGas,uint256 maxFeePerGas,uint256 maxPriorityFeePerGas,bytes paymasterAndData,bytes signature)'
const EPI=new ethers.Interface([`function handleOps(${OP}[] ops,address beneficiary)`,`function getUserOpHash(${OP} op) view returns (bytes32)`,'function getNonce(address,uint192) view returns (uint256)','event UserOperationEvent(bytes32 indexed h,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 cost,uint256 used)'])
const N=0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n
const passkey=()=>{const k=crypto.generateKeyPairSync('ec',{namedCurve:'P-256'}),j=k.publicKey.export({format:'jwk'}),h=s=>'0x'+Buffer.from(s,'base64url').toString('hex').padStart(64,'0');return{sk:k.privateKey,x:h(j.x),y:h(j.y),owner:C.encode(['bytes32','bytes32'],[h(j.x),h(j.y)])}}
/** A WebAuthn assertion over `hash`, wrapped the way the wallet reads it. */
const assertion=(k,hash,index)=>{
  const auth=Buffer.concat([crypto.createHash('sha256').update('klyro.usestakesync.xyz').digest(),Buffer.from([5,0,0,0,0])])
  const json=`{"type":"webauthn.get","challenge":"${Buffer.from(hash.slice(2),'hex').toString('base64url')}","origin":"https://klyro.usestakesync.xyz","crossOrigin":false}`
  const sig=crypto.sign('sha256',Buffer.concat([auth,crypto.createHash('sha256').update(json).digest()]),{key:k.sk,dsaEncoding:'ieee-p1363'})
  const r=BigInt('0x'+sig.subarray(0,32).toString('hex'));let s=BigInt('0x'+sig.subarray(32).toString('hex'));if(s>N/2n)s=N-s
  const a=C.encode(['tuple(bytes,string,uint256,uint256,uint256,uint256)'],[[auth,json,json.indexOf('"challenge"'),json.indexOf('"type"'),r,s]])
  return C.encode(['tuple(uint256,bytes)'],[[index,a]])
}
let n=0;const pass=m=>{n++;console.log('ok  ',m)}
;(async()=>{
const live=new ethers.JsonRpcProvider(RPC,undefined,{staticNetwork:true}), code={}
for(const a of [EP,MAKER,FACTORY,LIVE]){code[a]=await live.getCode(a);assert(code[a].length>2,'no live code at '+a)}
async function chain(chainId){
  const g=ganache.provider({logging:{quiet:true},wallet:{deterministic:true},chain:{hardfork:'shanghai',chainId,networkId:chainId},miner:{blockGasLimit:60_000_000}})
  for(const a in code)await g.request({method:'evm_setAccountCode',params:[a,code[a]]})
  const p=new ethers.BrowserProvider(g,undefined,{cacheTimeout:-1}),s=await Promise.all([0,1,2,3,4].map(i=>p.getSigner(i)))
  const dep=async name=>{const c=await new ethers.ContractFactory(A[name].abi,A[name].evm.bytecode.object,s[0]).deploy();await c.waitForDeployment();return c}
  const ep=new ethers.Contract(EP,EPI,s[0]),fac=new ethers.Contract(FACTORY,A.CoinbaseSmartWalletFactory.abi,s[0])
  return{g,p,s,ep,fac,impl:await dep('KlyroSmartWallet'),t:await dep('T'),later:async sec=>{await g.request({method:'evm_increaseTime',params:[sec]});await g.request({method:'evm_mine',params:[]})}}
}
const c=await chain(84532), [relay,g1,g2,bob,eve]=c.s.map(x=>x), fee=ethers.Wallet.createRandom().address
const k0=passkey(),k1=passkey(),k2=passkey(),thief=passkey()
const wa=await c.fac.getFunction('getAddress')([k0.owner],0), w=new ethers.Contract(wa,A.KlyroSmartWallet.abi,relay)
const enc=(f,a=[])=>w.interface.encodeFunctionData(f,a), xfer=(to,v)=>c.t.interface.encodeFunctionData('transfer',[to,v])
const self=(f,a)=>enc('execute',[wa,0,enc(f,a)])
async function build(ch,callData,{key=k0,index=0,initCode='0x',nonceKey=0n,hash}={}){
  const op={sender:wa,nonce:await ch.ep.getNonce(wa,nonceKey),initCode,callData,callGasLimit:3_000_000n,verificationGasLimit:3_000_000n,preVerificationGas:100_000n,maxFeePerGas:2_000_000_000n,maxPriorityFeePerGas:1_000_000_000n,paymasterAndData:'0x',signature:'0x'}
  op.signature=assertion(key,hash?await hash(op):await ch.ep.getUserOpHash(op),index);return op
}
/** Puts an operation through the EntryPoint: true or false for what it did; throws when its signature is refused. */
async function put(ch,op){const r=await(await ch.ep.handleOps([op],relay.address,{gasLimit:12_000_000})).wait();for(const l of r.logs)try{const e=EPI.parseLog(l);if(e?.name==='UserOperationEvent')return e.args.success}catch{}throw Error('no event')}
const go=async(callData,o)=>put(c,await build(c,callData,o))
const ok=async(m,d,o)=>{assert.equal(await go(d,o),true,m);pass(m)}
const no=async(m,d,o)=>{assert.equal(await go(d,o),false,m);pass('refused: '+m)}
const bad=async(m,f)=>{await assert.rejects(f,undefined,m);pass('refused: '+m)}
const fund=async(ch,e,t)=>{await(await ch.s[0].sendTransaction({to:wa,value:E(e)})).wait();await(await ch.t.mint(wa,t)).wait()}
const usd=a=>c.t.balanceOf(a)

await fund(c,'50',1000n)
await ok('first send creates the wallet through the live factory',enc('executeBatch',[[[c.t.target,0,xfer(bob.address,10n)],[c.t.target,0,xfer(fee,1n)]]]),{initCode:ethers.concat([FACTORY,c.fac.interface.encodeFunctionData('createAccount',[[k0.owner],0])])})
const slot='0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const implNow=async()=>ethers.getAddress(ethers.dataSlice(await c.p.getStorage(wa,slot),12))
assert.equal(await implNow(),ethers.getAddress(LIVE));pass('it runs the same Coinbase version as production')
await ok('add a second device',self('addOwnerPublicKey',[k1.x,k1.y]))
await ok('add a third',self('addOwnerPublicKey',[k2.x,k2.y]))
await ok('remove the second, leaving a gap',self('removeOwnerAtIndex',[1,k1.owner]))
const before=[await c.p.getStorage(wa,slot),await usd(wa)]
await ok('a passkey upgrades the wallet in one step',self('upgradeToAndCall',[c.impl.target,'0x']))
assert.equal(await implNow(),ethers.getAddress(c.impl.target));assert.equal(await usd(wa),before[1])
assert.deepEqual([await w.ownerAtIndex(0),await w.ownerAtIndex(1),await w.ownerAtIndex(2),await w.nextOwnerIndex(),await w.removedOwnersCount()],[k0.owner,'0x',k2.owner,3n,1n])
assert.equal(await w.locked(),false);assert.equal((await w.recovery()).guardians.length,0);pass('same address, money, devices and gap; no rule is on')
await bad('initialize again',async()=>(await w.connect(eve).initialize([thief.owner],{gasLimit:500000})).wait())
await bad('initialize the implementation itself',async()=>(await c.impl.connect(eve).initialize([thief.owner],{gasLimit:500000})).wait())
await ok('send with the first device',enc('execute',[c.t.target,0,xfer(bob.address,10n)]))
await ok('send with the third device',enc('execute',[c.t.target,0,xfer(bob.address,10n)]),{key:k2,index:2})
await bad('a passkey that is not an owner',()=>go(enc('execute',[c.t.target,0,xfer(eve.address,10n)]),{key:thief}))
await bad('the removed device',()=>go(enc('execute',[c.t.target,0,xfer(eve.address,10n)]),{key:k1,index:1}))
await bad('a payment changed after it was signed',async()=>{const op=await build(c,enc('execute',[c.t.target,0,xfer(bob.address,1n)]));op.callData=enc('execute',[c.t.target,0,xfer(eve.address,1n)]);return put(c,op)})
{const op=await build(c,enc('execute',[c.t.target,0,xfer(bob.address,1n)]));assert.equal(await put(c,op),true);await bad('the same payment sent twice',()=>put(c,op))}

// Signatures used off the wallet (USDC permit).
const h=ethers.id('permit'),sig=assertion(k0,await w.replaySafeHash(h),0)
assert.equal(await w.isValidSignature(h,sig),'0x1626ba7e');pass('signs messages while no rule is on')

// Limits, in the shape Klyro sends: the payment and its fee in one batch.
const paid=(to,v,f=1n)=>enc('executeBatch',[[[c.t.target,0,xfer(to,v)],[c.t.target,0,xfer(fee,f)]]])
await ok('set a limit of 100 a payment, 150 a day',self('setLimit',[c.t.target,100,150]))
assert.equal(await w.isValidSignature(h,sig),'0xffffffff');pass('refused: the same message signature once a limit is on')
{const b=await usd(bob.address);await no('over the limit',paid(bob.address,101n));assert.equal(await usd(bob.address),b);pass('and nothing moved')}
await ok('at the limit, with its fee',paid(bob.address,100n))
{const b=await usd(bob.address);await no('over the day in a batch: the whole batch goes back',enc('executeBatch',[[[c.t.target,0,xfer(bob.address,40n)],[c.t.target,0,xfer(bob.address,40n)]]]));assert.equal(await usd(bob.address),b);pass('and nothing moved')}
await no('transfer with extra bytes to dodge the limit',enc('execute',[c.t.target,0,xfer(bob.address,101n)+'00']))
await no('approve over the limit',enc('execute',[c.t.target,0,c.t.interface.encodeFunctionData('approve',[eve.address,101])]))
await no('nested execute over the limit',self('execute',[c.t.target,0,xfer(bob.address,101n)]))
await c.later(86400);await ok('a new day',paid(bob.address,100n));await ok('limit off',self('setLimit',[c.t.target,0,0]))

await ok('allowlist with only the recipient',enc('executeBatch',[[[wa,0,enc('setAllowed',[bob.address,true])],[wa,0,enc('setAllowlist',[true])]]]))
await no('a payment whose fee address is not listed',paid(bob.address,5n))
await ok('list the fee address',self('setAllowed',[fee,true]));await ok('then it goes',paid(bob.address,5n))
await no('someone not listed',paid(eve.address,5n));await ok('allowlist off',self('setAllowlist',[false]))

const gs=[g1.address,g2.address].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1),signer=a=>a===g1.address?g1:g2
await ok('2 guardians, 10 minutes',self('setRecovery',[gs,2,600]))
await(await w.connect(g1).guardianLock()).wait()
{const b=await usd(bob.address);await no('a payment while locked',paid(bob.address,5n));await no('adding a device while locked',self('addOwnerPublicKey',[thief.x,thief.y]));await no('announcing an upgrade while locked',self('proposeUpgrade',[LIVE]));assert.equal(await usd(bob.address),b)}
await ok('the owner unlocks',self('unlock'))

// Upgrades after the first.
await no('an upgrade nobody announced',self('upgradeToAndCall',[LIVE,'0x']))
await ok('announce one',self('proposeUpgrade',[LIVE]));await no('before its day is over',self('upgradeToAndCall',[LIVE,'0x']))
await no('an implementation other than the announced one',self('upgradeToAndCall',[c.impl.target,'0x']))
await bad('a stranger cancels it',async()=>(await w.connect(eve).guardianCancelUpgrade({gasLimit:200000})).wait())
await(await w.connect(g2).guardianCancelUpgrade()).wait();await c.later(86401);await no('one a guardian cancelled',self('upgradeToAndCall',[LIVE,'0x']))

// One owner change signed once for every chain.
const d=await chain(11155111);await(await d.fac.createAccount([k0.owner],0)).wait();await fund(d,'5',100n);const dw=new ethers.Contract(wa,A.KlyroSmartWallet.abi,d.s[0])
assert.equal(d.impl.target,c.impl.target);assert.equal(await put(d,await build(d,self('upgradeToAndCall',[d.impl.target,'0x']))),true)
const all=f=>build(c,enc('executeWithoutChainIdValidation',[[f]]),{nonceKey:8453n,hash:op=>w.getUserOpHashWithoutChainId(op)})
{const op=await all(enc('addOwnerPublicKey',[k1.x,k1.y]));assert.equal(await put(c,op),true);assert.equal(await put(d,op),true);assert.equal(await dw.isOwnerPublicKey(k1.x,k1.y),true);pass('one signature adds a device on both chains')}
{const op=await build(c,enc('execute',[c.t.target,0,xfer(bob.address,1n)]));await bad('a payment for one chain used on the other',()=>put(d,op))}
assert.equal(await put(c,await all(enc('execute',[c.t.target,0,xfer(bob.address,1n)]))),false);pass('refused: a payment signed for every chain')
assert.equal(await put(c,await all(enc('upgradeToAndCall',[c.impl.target,'0x']))),false);pass('refused: an unannounced upgrade signed for every chain')
await ok('lock',self('lock'));assert.equal(await put(c,await all(enc('addOwnerPublicKey',[thief.x,thief.y]))),false);pass('refused: an owner change for every chain while locked')

// Recovery to a real new passkey, while a thief holds the old one.
const nk=passkey()
await(await w.connect(signer(gs[0])).approveRecovery(thief.x,thief.y)).wait()
await bad('a second guardian with another key wiping the first approval',async()=>(await w.connect(signer(gs[1])).approveRecovery(nk.x,nk.y,{gasLimit:500000})).wait())
await c.later(7*86400+1);await(await w.connect(signer(gs[1])).approveRecovery(nk.x,nk.y)).wait();pass('a stale proposal can be replaced after 7 days')
await(await w.connect(signer(gs[0])).approveRecovery(nk.x,nk.y)).wait()
await ok('unlock, as a thief with the old passkey could',self('unlock'));await ok('and announce an upgrade',self('proposeUpgrade',[LIVE]))
await c.later(86401);await(await w.connect(eve).executeRecovery({gasLimit:3_000_000})).wait()
assert.equal((await w.recovery()).guardians.length,0)
for(const k of [k0,k1,k2])assert.equal(await w.isOwnerPublicKey(k.x,k.y),false)
const at=Number(await w.nextOwnerIndex())-1;pass('recovery removes every old device and every guardian')
assert.deepEqual([...await w.pendingUpgrade()],[Z,0n],'recovery leaves the thief’s announced upgrade pending');pass('and forgets the upgrade announced before it')
await bad('the old passkey',()=>go(paid(eve.address,1n)));await ok('the new passkey pays',paid(bob.address,1n),{key:nk,index:at})
console.log(n,'checks passed')
process.exit(0)
})().catch(e=>{console.log('FAIL',(e.stack||e.message).slice(0,900));process.exit(1)})

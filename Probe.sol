// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Simulation only. Injected at a synthetic address for a single eth_call.
// No deployed account, real token approval, persistent balance or broadcast.
interface Coin {
 function deposit() external payable;
 function balanceOf(address) external view returns(uint);
 function transfer(address,uint) external returns(bool);
}
interface Pool {
 function token0() external view returns(address);
 function token1() external view returns(address);
 function swap(uint,uint,address,bytes calldata) external;
 function swap(address,bool,int256,uint160,bytes calldata) external returns(int256,int256);
}
contract Probe {
 address constant USDT=0x55d398326f99059fF775485246999027B3197955;
 address constant WBNB=0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c;
 address payer;
 address pool;
 uint owed;
 function pancakeV3SwapCallback(int256 a,int256 b,bytes calldata) external {
  require(msg.sender==pool && owed>0 && (a>0)!=(b>0));
  uint due=uint(a>0?a:b);
  require(due==owed);
  owed=0;
  require(Coin(payer).transfer(msg.sender,due));
 }
 function hop(address pair,address asset,uint amount,uint expected,bool concentrated) internal returns(address next,uint actual){
  Pool p=Pool(pair);
  bool zero=asset==p.token0();
  require(zero||asset==p.token1());
  next=zero?p.token1():p.token0();
  uint beforeSwap=Coin(next).balanceOf(address(this));
  if(concentrated){
   payer=asset;pool=pair;owed=amount;
   p.swap(address(this),zero,int256(amount),zero?4295128740:1461446703485210103287273052203988822378723970341,"");
   require(owed==0);
   pool=address(0);payer=address(0);
  }else{
   require(Coin(asset).transfer(pair,amount));
   p.swap(zero?0:expected,zero?expected:0,address(this),"");
  }
  actual=Coin(next).balanceOf(address(this))-beforeSwap;
  require(actual==expected && actual>0);
 }
 function probe(address seed,uint input,uint flags,address[] calldata pairs,uint[] calldata outputs) external payable returns(uint,uint){
  require(address(this)==address(0xB101)&&msg.sender==address(0xA100));
  require(pairs.length>=3&&pairs.length<=32&&outputs.length==pairs.length);
  Coin(WBNB).deposit{value:msg.value}();
  (address asset,uint n)=hop(seed,WBNB,msg.value,input,false);
  require(asset==USDT);
  uint start=gasleft();
  for(uint i;i<pairs.length;i++){
   require(pairs[i]!=seed);
   (asset,n)=hop(pairs[i],asset,n,outputs[i],flags&(1<<i)!=0);
  }
  require(asset==USDT&&Coin(USDT).balanceOf(address(this))==n);
  return (n,start-gasleft());
 }
}

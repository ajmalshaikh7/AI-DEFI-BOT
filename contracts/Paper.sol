// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

// Runtime injected only into disposable eth_call state. Never deploy or fund.
interface Token {
 function balanceOf(address) external view returns(uint);
 function transfer(address,uint) external returns(bool);
}
interface Pair {
 function token0() external view returns(address);
 function token1() external view returns(address);
 function getReserves() external view returns(uint112,uint112,uint32);
 function swap(uint,uint,address,bytes calldata) external;
 function swap(address,bool,int256,uint160,bytes calldata) external returns(int256,int256);
 function getTokenX() external view returns(address);
 function getTokenY() external view returns(address);
 function swap(bool,address) external returns(bytes32);
}
contract Paper {
 struct Leg { Pair pool; Token out; uint8 kind; }
 address private active;
 Token private pay;
 uint private due;
 function run(Token start,uint amount,Leg[] calldata path) external returns(uint,uint) {
  uint gasStart=gasleft();
  require(active==address(0)&&start.balanceOf(address(this))==amount);
  Token token=start;
  for(uint i;i<path.length;i++){
   Leg calldata l=path[i];
   Pair p=l.pool;
   bool lb=l.kind==2;
   address x=lb?p.getTokenX():p.token0();
   address y=lb?p.getTokenY():p.token1();
   bool forward=x==address(token);
   require((forward?y:x)==address(l.out)&&(forward?x:y)==address(token)&&x!=y);
   require(l.out.balanceOf(address(this))==0);
   if(l.kind==1){
    active=address(p); pay=token; due=amount;
    p.swap(address(this),forward,int256(amount),forward?4295128740:1461446703485210103287273052203988822378723970341,"");
    require(active==address(0));
   }else{
    require(token.transfer(address(p),amount));
    if(lb)p.swap(forward,address(this));
    else{
     (uint a,uint b,)=p.getReserves();
     (uint ri,uint ro)=forward?(a,b):(b,a);
     uint output=amount*997*ro/(ri*1000+amount*997);
     p.swap(forward?0:output,forward?output:0,address(this),"");
    }
   }
   require(token.balanceOf(address(this))==0);
   token=l.out;
   amount=token.balanceOf(address(this));
   require(amount>0);
  }
  require(token==start);
  return (amount,gasStart-gasleft());
 }
 function callback(int256 a,int256 b) private {
  require(msg.sender==active&&((a>0&&b<0)||(b>0&&a<0))&&uint(a>0?a:b)==due);
  active=address(0);
  require(pay.transfer(msg.sender,due));
 }
 function uniswapV3SwapCallback(int256 a,int256 b,bytes calldata) external {callback(a,b);}
 function pancakeV3SwapCallback(int256 a,int256 b,bytes calldata) external {callback(a,b);}
 function algebraSwapCallback(int256 a,int256 b,bytes calldata) external {callback(a,b);}
}

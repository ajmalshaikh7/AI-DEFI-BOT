// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
interface Token {
    function transfer(address,uint256) external returns(bool);
    function balanceOf(address) external view returns(uint256);
    function deposit() external payable;
    function withdraw(uint256) external;
}
interface Pair {
    function token0() external view returns(address);
    function token1() external view returns(address);
    function getReserves() external view returns(uint112,uint112,uint32);
    function swap(uint,uint,address,bytes calldata) external;
}
contract Relay {
    Token constant wrapped = Token(0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d);
    address public owner;
    address public operator;
    uint public expires;
    uint public trades;
    uint public constant capital=4.99 ether;
    bool public closed;
    bool private executing;
    mapping(address=>bool) public approved;
    event Settled(uint input,uint output);
    constructor(address signer,address[] memory pools) payable {
        require(block.chainid==100 && msg.value==5 ether && signer!=address(0) && signer!=msg.sender);
        require(pools.length>=2 && pools.length<=12);
        owner=msg.sender;
        operator=signer;
        expires=block.timestamp+24 hours;
        for(uint i;i<pools.length;i++)approved[pools[i]]=true;
        (bool ok,)=payable(signer).call{value:0.01 ether}("");
        require(ok);
    }
    receive() external payable {require(msg.sender==address(wrapped));}
    function withdraw() external {
        require(msg.sender==owner && !executing && !closed);
        closed=true;
        (bool ok,)=payable(owner).call{value:address(this).balance}("");
        require(ok);
    }
    function execute(address[] calldata path,uint amount,uint deadline,uint gasCap) external returns(uint n){
        require(msg.sender==operator && !executing && !closed && block.timestamp<expires);
        require(block.number<=deadline && deadline<=block.number+3 && trades<100);
        require(amount>0 && amount<=capital && tx.gasprice<=gasCap && gasCap<=10 gwei);
        require(path.length>=2 && path.length<=4);
        executing=true;
        trades++;
        n=amount;
        wrapped.deposit{value:n}();
        address asset=address(wrapped);
        for(uint i;i<path.length;i++){
            require(approved[path[i]]);
            for(uint j;j<i;j++)require(path[i]!=path[j]);
            (asset,n)=hop(Pair(path[i]),asset,n);
            require((asset==address(wrapped))==(i+1==path.length));
        }
        require(n>=amount+0.005 ether+amount/1000+700000*gasCap);
        wrapped.withdraw(n);
        (bool ok,)=payable(owner).call{value:n-amount}("");
        require(ok);
        require(address(this).balance>=capital);
        emit Settled(amount,n);
        executing=false;
    }
    function hop(Pair pair,address asset,uint n) private returns(address next,uint out){
        bool forward=pair.token0()==asset;
        require(forward||pair.token1()==asset);
        next=forward?pair.token1():pair.token0();
        (uint x,uint y,)=pair.getReserves();
        if(!forward)(x,y)=(y,x);
        out=n*997*y/(x*1000+n*997);
        uint beforeSwap=Token(next).balanceOf(address(this));
        require(out>0 && Token(asset).transfer(address(pair),n));
        pair.swap(forward?0:out,forward?out:0,address(this),"");
        require(Token(next).balanceOf(address(this))==beforeSwap+out);
    }
}

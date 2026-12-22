// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
contract MockToken is ERC20 {
    constructor(string memory name) ERC20(name,name) {}
    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to,uint256 amount) external { _mint(to,amount); }
}
contract MockPair {}
contract MockRouter {
    address public immutable factory;
    address public immutable pair;
    uint256 public multiplier;
    bool public blocked;
    address immutable tokenA;
    address immutable tokenB;
    constructor(address a,address b,uint256 m) {
        factory=address(this);pair=address(new MockPair());tokenA=a;tokenB=b;multiplier=m;
    }
    function setMultiplier(uint256 m) external { multiplier=m; }
    function setBlocked(bool b) external { blocked=b; }
    function getPair(address a,address b) external view returns(address) {
        return a==tokenA && b==tokenB?pair:address(0);
    }
    function swapExactTokensForTokens(uint256 amount,uint256 minOut,address[] calldata path,address recipient,uint256 deadline) external returns(uint256[] memory amounts) {
        require(!blocked,"Sell blocked");
        require(path[0]==tokenA&&path[1]==tokenB&&deadline>=block.timestamp,"Invalid path");
        uint256 out=amount*multiplier/10000;
        require(out>=minOut,"Too little output");
        require(IERC20(tokenA).transferFrom(msg.sender,address(this),amount),"Input");
        require(IERC20(tokenB).transfer(recipient,out),"Output");
        amounts=new uint256[](2);amounts[0]=amount;amounts[1]=out;
    }
}

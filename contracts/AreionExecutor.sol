// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IV2Router {
    function factory() external view returns (address);
    function swapExactTokensForTokens(uint256,uint256,address[] calldata,address,uint256)
        external returns (uint256[] memory);
}
interface IV2Factory {
    function getPair(address,address) external view returns (address);
}

/// @notice Experimental, custodial USDC-only executor; NOT audited.
/// @dev One instance per chain. Only reviewed router schemas are enabled.
///      Owner controls allowlists/withdrawals. A separate operator may execute only.
contract AreionExecutor is ReentrancyGuard {
    using SafeERC20 for IERC20;
    struct Call { address target; address pool; bytes data; }

    IERC20 public immutable usdc;
    address public immutable owner;
    address public operator;
    bool public paused = true;
    uint256 public constant AMOUNT_IN = 10_000_000;
    uint256 public constant NET_FLOOR = 20_000;
    mapping(address => address) public allowedRouters; // vetted V2 router -> factory

    event RouteExecuted(uint256 amountIn, uint256 profit, address indexed operator);
    event RouterConfigured(address indexed router, address indexed factory);
    event OperatorConfigured(address indexed operator);
    event Paused(bool paused);

    modifier onlyOwner() { require(msg.sender == owner, "Owner only"); _; }
    constructor(address nativeUSDC, address initialOperator) {
        require(nativeUSDC.code.length > 0 && initialOperator != address(0), "Invalid config");
        if (block.chainid == 42161) require(nativeUSDC == address(bytes20(hex"af88d065e77c8cc2239327c5edb3a432268e5831")), "Wrong USDC");
        else if (block.chainid == 8453) require(nativeUSDC == address(bytes20(hex"833589fcd6edb6e08f4c7c32d4f71b54bda02913")), "Wrong USDC");
        else if (block.chainid == 146) require(nativeUSDC == address(bytes20(hex"29219dd400f2bf60e5a23d13be72b486d4038894")), "Wrong USDC");
        else require(block.chainid == 31337, "Unsupported chain");
        require(IERC20Metadata(nativeUSDC).decimals() == 6, "Expected 6 decimals");
        usdc = IERC20(nativeUSDC);
        owner = msg.sender;
        operator = initialOperator;
    }
    function setOperator(address next) external onlyOwner {
        require(next != address(0), "Invalid operator");
        operator = next; emit OperatorConfigured(next);
    }
    function setPaused(bool value) external onlyOwner {
        paused = value; emit Paused(value);
    }
    function setRouter(address router, address factory) external onlyOwner {
        if (factory != address(0)) {
            require(router.code.length > 0 && factory.code.length > 0, "Invalid router");
            require(IV2Router(router).factory() == factory, "Wrong factory");
        }
        allowedRouters[router] = factory; emit RouterConfigured(router, factory);
    }
    function withdraw(address token, uint256 amount) external onlyOwner nonReentrant {
        require(paused, "Pause first");
        IERC20(token).safeTransfer(owner, amount);
    }

    function executeRoute(Call[] calldata calls, uint256 amountIn, uint256 minProfit, uint256 deadline)
        external nonReentrant returns (uint256 profit)
    {
        require(msg.sender == operator && !paused, "Execution disabled");
        require(amountIn == AMOUNT_IN && minProfit >= NET_FLOOR, "Invalid trade limits");
        require(calls.length >= 3 && calls.length <= 5, "Invalid route length");
        require(deadline >= block.timestamp && deadline <= block.timestamp + 60, "Invalid deadline");
        uint256 balanceBefore = usdc.balanceOf(address(this));
        require(balanceBefore >= amountIn, "Insufficient USDC");
        address token = address(usdc);
        uint256 amount = amountIn;
        address[] memory visited = new address[](calls.length);
        for (uint256 i; i < calls.length; ++i) {
            for (uint256 j; j < i; ++j) require(calls[j].pool != calls[i].pool, "Repeated pool");
            (token, amount) = _hop(calls[i], token, amount, deadline);
            if (i + 1 == calls.length) require(token == address(usdc), "USDC exit required");
            else {
                require(token != address(usdc), "Early USDC exit");
                for (uint256 j; j < i; ++j) require(visited[j] != token, "Repeated token");
                visited[i] = token;
            }
        }
        uint256 balanceAfter = usdc.balanceOf(address(this));
        require(balanceAfter >= balanceBefore + minProfit, "Unprofitable route");
        profit = balanceAfter - balanceBefore;
        emit RouteExecuted(amountIn, profit, msg.sender);
    }
    function _hop(Call calldata c, address token, uint256 amount, uint256 deadline)
        private returns (address next, uint256 received)
    {
        address factory = allowedRouters[c.target];
        require(factory != address(0) && c.target.code.length > 0, "Router not allowed");
        require(c.data.length >= 4 && bytes4(c.data[:4]) == IV2Router.swapExactTokensForTokens.selector, "Selector not allowed");
        // Decode one approved schema; never forward flexible multicall/delegatecall data.
        (uint256 placeholder, uint256 minOut, address[] memory path, address recipient, uint256 expiry)
            = abi.decode(c.data[4:], (uint256,uint256,address[],address,uint256));
        require(placeholder == 0 && minOut > 0 && path.length == 2 && path[0] == token &&
            recipient == address(this) && expiry == deadline, "Invalid hop payload");
        next = path[1];
        require(next != token && token.code.length > 0 && next.code.length > 0, "Invalid ERC20 hop");
        require(c.pool.code.length > 0 && IV2Router(c.target).factory() == factory &&
            IV2Factory(factory).getPair(token,next) == c.pool, "Pool mismatch");
        IERC20 input = IERC20(token); IERC20 output = IERC20(next);
        uint256 beforeIn = input.balanceOf(address(this));
        uint256 beforeOut = output.balanceOf(address(this));
        require(beforeIn >= amount && amount > 0, "Insufficient hop balance");
        input.forceApprove(c.target, amount);
        (bool ok,) = c.target.call(abi.encodeCall(IV2Router.swapExactTokensForTokens,(amount,minOut,path,address(this),deadline)));
        require(ok, "Swap failed");
        input.forceApprove(c.target, 0);
        require(input.balanceOf(address(this)) == beforeIn - amount, "Unexpected input spent");
        uint256 afterOut = output.balanceOf(address(this));
        require(afterOut >= beforeOut + minOut, "Insufficient output");
        received = afterOut - beforeOut;
    }
}

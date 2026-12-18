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

/// @notice Experimental prefunded native-USDC executor. No routes stored between trades.
/// @dev The operator cannot withdraw, change policy, or send arbitrary calldata.
contract AreionExecutor is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // V2 instruction = selector (4), exact pool (20), output token (20), minimum out (32).
    // Derive input token, amount, recipient and expiry inside this contract.
    struct Call { address target; bytes data; }

    IERC20 public immutable usdc;
    address public immutable owner;
    // One storage slot for the frequently accessed policy.
    address public operator;
    bool public paused = true;
    uint64 public maxGasPriceWei;
    uint24 public minGasReserve; // micro-USDC, independent backstop chosen by the owner
    uint256 public constant AMOUNT_IN = 10_000_000;
    uint256 public constant NET_FLOOR = 20_000;
    mapping(address => address) public allowedRouters;

    // Avalanche uses explicit, expiring runs. The browser also counts reverted attempts.
    uint48 public runUntil;
    uint16 public remaining;
    uint32 public runFloor;
    event RunStarted(address indexed signer, uint48 until, uint16 count, uint256 gasFunding);
    event RouteExecuted(uint256 amountIn, uint256 grossProfit, address indexed operator);
    event RouterConfigured(address indexed router, address indexed factory);
    event OperatorConfigured(address indexed operator);
    event FeePolicyConfigured(uint64 maxGasPriceWei, uint24 minGasReserve);
    event Paused(bool paused);

    error OwnerOnly();
    error ExecutionDisabled();
    error PauseFirst();
    error BadConfiguration();
    error FeeCapExceeded();
    error InvalidTradeLimits();
    error InvalidDeadline();
    error InsufficientUSDC();
    error InvalidRoute();
    error InvalidInstruction();
    error UnauthorizedRouter();
    error WrongPool();
    error SwapFailed(uint256 index);
    error WrongInputSpent();
    error AllowanceNotCleared();
    error InsufficientOutput();
    error UnprofitableRoute();

    modifier onlyOwner() { if (msg.sender != owner) revert OwnerOnly(); _; }
    constructor(address nativeUSDC, address initialOperator) {
        if (nativeUSDC.code.length == 0 || initialOperator == address(0)) revert BadConfiguration();
        if (block.chainid == 43114) {
            if (nativeUSDC != address(bytes20(hex"b97ef9ef8734c71904d8002f8b6bc66dd9c48a6e"))) revert BadConfiguration();
        } else if (block.chainid == 42161) {
            if (nativeUSDC != address(bytes20(hex"af88d065e77c8cc2239327c5edb3a432268e5831"))) revert BadConfiguration();
        } else if (block.chainid == 8453) {
            if (nativeUSDC != address(bytes20(hex"833589fcd6edb6e08f4c7c32d4f71b54bda02913"))) revert BadConfiguration();
        } else if (block.chainid == 146) {
            if (nativeUSDC != address(bytes20(hex"29219dd400f2bf60e5a23d13be72b486d4038894"))) revert BadConfiguration();
        } else if (block.chainid != 31337) revert BadConfiguration();
        if (IERC20Metadata(nativeUSDC).decimals() != 6) revert BadConfiguration();
        usdc = IERC20(nativeUSDC);
        owner = msg.sender;
        operator = initialOperator;
    }

    function executionPolicy() external view returns (address, address, bool, uint64, uint24) {
        return (address(usdc), operator, paused, maxGasPriceWei, minGasReserve);
    }
    /// @dev The only AVAX sent goes to a dedicated, owner-selected gas account.
    /// The principal is prefunded separately, with no standing wallet allowance.
    function startRun(address signer, uint64 cap, uint24 reserve, uint32 floor,
                      uint48 until, uint16 count, address[2] calldata routers,
                      address[2] calldata factories) external payable onlyOwner nonReentrant {
        if (block.chainid != 43114 || signer == address(0) || signer == owner ||
            signer.code.length != 0 || msg.value > 0.05 ether ||
            until <= block.timestamp || until > block.timestamp + 1 hours ||
            count == 0 || count > 20 || cap == 0 || cap > 100 gwei ||
            reserve == 0 || floor < NET_FLOOR || usdc.balanceOf(address(this)) < AMOUNT_IN)
            revert BadConfiguration();
        for (uint256 i; i < 2; ++i) {
            if (factories[i] == address(0)) revert BadConfiguration();
            _setRouter(routers[i], factories[i]);
        }
        operator = signer;
        maxGasPriceWei = cap;
        minGasReserve = reserve;
        runFloor = floor;
        runUntil = until;
        remaining = count;
        paused = false;
        if (msg.value != 0) {
            (bool sent,) = payable(signer).call{value: msg.value}("");
            if (!sent) revert BadConfiguration();
        }
        emit RunStarted(signer, until, count, msg.value);
        emit Paused(false);
    }
    function closeRun() external onlyOwner nonReentrant {
        paused = true;
        remaining = 0;
        runUntil = 0;
        operator = owner;
        emit Paused(true);
        uint256 amount = usdc.balanceOf(address(this));
        if (amount != 0) usdc.safeTransfer(owner, amount);
    }
    function setOperator(address next) external onlyOwner {
        if (next == address(0)) revert BadConfiguration();
        operator = next;
        emit OperatorConfigured(next);
    }
    function setFeePolicy(uint64 maxWei, uint24 reserve) external onlyOwner {
        if (!paused) revert PauseFirst();
        if (maxWei == 0 || reserve == 0) revert BadConfiguration();
        maxGasPriceWei = maxWei;
        minGasReserve = reserve;
        emit FeePolicyConfigured(maxWei, reserve);
    }
    function setPaused(bool value) external onlyOwner {
        if (!value && maxGasPriceWei == 0) revert BadConfiguration();
        paused = value;
        emit Paused(value);
    }
    function setRouter(address router, address factory) external onlyOwner {
        _setRouter(router, factory);
    }
    function _setRouter(address router, address factory) private {
        if (factory != address(0)) {
            if (router.code.length == 0 || factory.code.length == 0 ||
                IV2Router(router).factory() != factory) revert BadConfiguration();
        }
        allowedRouters[router] = factory;
        emit RouterConfigured(router, factory);
    }
    function withdraw(address token, uint256 amount) external onlyOwner nonReentrant {
        if (!paused) revert PauseFirst();
        IERC20(token).safeTransfer(owner, amount);
    }

    function executeRoute(Call[] calldata calls, uint256 amountIn, uint256 minProfit, uint256 deadline)
        external nonReentrant returns (uint256 profit)
    {
        if (msg.sender != operator || paused) revert ExecutionDisabled();
        if (block.chainid == 43114) {
            if (block.timestamp >= runUntil || remaining == 0) revert ExecutionDisabled();
            if (minProfit < uint256(runFloor) + minGasReserve) revert InvalidTradeLimits();
            --remaining;
        }
        // GASPRICE exposes the effective execution price, not a rollup's separate data fees.
        if (tx.gasprice > maxGasPriceWei) revert FeeCapExceeded();
        if (amountIn != AMOUNT_IN || minProfit < NET_FLOOR + minGasReserve) revert InvalidTradeLimits();
        if (calls.length < 3 || calls.length > 5) revert InvalidRoute();
        if (deadline < block.timestamp || deadline > block.timestamp + 60) revert InvalidDeadline();
        uint256 balanceBefore = usdc.balanceOf(address(this));
        if (balanceBefore < amountIn) revert InsufficientUSDC();

        address token = address(usdc);
        uint256 amount = amountIn;
        address[5] memory pools;
        address[5] memory outputs;
        for (uint256 i; i < calls.length; ++i) {
            bytes calldata data = calls[i].data;
            if (data.length != 76 || bytes4(data[:4]) != IV2Router.swapExactTokensForTokens.selector)
                revert InvalidInstruction();
            address pool = address(bytes20(data[4:24]));
            address next = address(bytes20(data[24:44]));
            uint256 minOut = uint256(bytes32(data[44:76]));
            bool last = i + 1 == calls.length;
            if ((next == address(usdc)) != last || next == token || next.code.length == 0 || minOut == 0)
                revert InvalidRoute();
            for (uint256 j; j < i; ++j) {
                if (pool == pools[j] || next == outputs[j]) revert InvalidRoute();
            }
            pools[i] = pool;
            outputs[i] = next;
            if (last && minOut < amountIn + minProfit) minOut = amountIn + minProfit;
            amount = _hop(i, calls[i].target, pool, token, next, amount, minOut, deadline);
            token = next;
        }
        uint256 balanceAfter = usdc.balanceOf(address(this));
        if (balanceAfter < balanceBefore + minProfit) revert UnprofitableRoute();
        profit = balanceAfter - balanceBefore;
        emit RouteExecuted(amountIn, profit, msg.sender);
    }

    function _hop(uint256 i, address target, address pool, address token, address next,
                  uint256 amount, uint256 minOut, uint256 deadline) private returns (uint256) {
        address factory = allowedRouters[target];
        if (factory == address(0) || target.code.length == 0 || IV2Router(target).factory() != factory)
            revert UnauthorizedRouter();
        if (pool.code.length == 0 || IV2Factory(factory).getPair(token, next) != pool) revert WrongPool();

        IERC20 input = IERC20(token);
        IERC20 output = IERC20(next);
        uint256 beforeIn = input.balanceOf(address(this));
        uint256 beforeOut = output.balanceOf(address(this));
        if (beforeIn < amount || amount == 0) revert WrongInputSpent();
        address[] memory path = new address[](2);
        path[0] = token;
        path[1] = next;
        input.forceApprove(target, amount);
        (bool ok,) = target.call(abi.encodeCall(
            IV2Router.swapExactTokensForTokens, (amount, minOut, path, address(this), deadline)
        ));
        if (!ok) revert SwapFailed(i);
        input.forceApprove(target, 0);
        if (input.allowance(address(this), target) != 0) revert AllowanceNotCleared();
        if (input.balanceOf(address(this)) != beforeIn - amount) revert WrongInputSpent();
        uint256 afterOut = output.balanceOf(address(this));
        if (afterOut < beforeOut + minOut) revert InsufficientOutput();
        return afterOut - beforeOut;
    }
}

// SPDX-License-Identifier: LicenseRef-Mint-Guard-Source-Available
pragma solidity 0.8.39;

// TESTNET ONLY: a tiny NFT contract that works with OpenSea's real SeaDrop
// contract, so Mint Guard can rehearse a signed (allowlist) stage on Robinhood
// Chain testnet. It is NOT a real NFT contract: it has no metadata, no
// approvals and no safety features beyond what the rehearsal needs.
//
// What SeaDrop needs from an NFT contract (checked against SeaDrop's source and
// the bytecode deployed at 0x00005EA00Ac477B1030CE78506496e8C2dE24bf5 on testnet):
//   - getMintStats(minter): how many the wallet minted, total supply, max supply;
//   - mintSeaDrop(minter, quantity): mint, callable only by SeaDrop;
//   - supportsInterface(...) true, so SeaDrop accepts our setup calls.
// The owner (our testnet-only test owner) sets up one signed stage: it is the
// creator who gets paid, an allowed fee recipient, and the signer that stands
// in for OpenSea.

struct SignedMintValidationParams {
    uint80 minMintPrice;
    uint24 maxMaxTotalMintableByWallet;
    uint40 minStartTime;
    uint40 maxEndTime;
    uint40 maxMaxTokenSupplyForStage;
    uint16 minFeeBps;
    uint16 maxFeeBps;
}

interface ISeaDropAdmin {
    function updateCreatorPayoutAddress(address payoutAddress) external;
    function updateAllowedFeeRecipient(address feeRecipient, bool allowed) external;
    function updateSignedMintValidationParams(address signer, SignedMintValidationParams calldata params) external;
}

contract TestDrop {
    string public name;
    string public symbol;
    address public immutable owner;
    address public immutable seaDrop;
    uint256 public immutable maxSupply;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(uint256 => address) private _owners;
    mapping(address => uint256) private _numMinted;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);

    constructor(string memory name_, string memory symbol_, uint256 maxSupply_, address seaDrop_) {
        name = name_;
        symbol = symbol_;
        maxSupply = maxSupply_;
        seaDrop = seaDrop_;
        owner = msg.sender;
    }

    // Test-only shortcut: SeaDrop asks this before accepting setup calls.
    function supportsInterface(bytes4) external pure returns (bool) {
        return true;
    }

    // The owner registers the creator payout, the fee recipient and the signer in SeaDrop.
    function setUpSignedStage(address signer, address feeRecipient, SignedMintValidationParams calldata params) external {
        require(msg.sender == owner, "only owner");
        ISeaDropAdmin(seaDrop).updateCreatorPayoutAddress(owner);
        ISeaDropAdmin(seaDrop).updateAllowedFeeRecipient(feeRecipient, true);
        ISeaDropAdmin(seaDrop).updateSignedMintValidationParams(signer, params);
    }

    function mintSeaDrop(address minter, uint256 quantity) external {
        require(msg.sender == seaDrop, "only SeaDrop");
        require(totalSupply + quantity <= maxSupply, "sold out");
        _numMinted[minter] += quantity;
        balanceOf[minter] += quantity;
        for (uint256 i = 0; i < quantity; i++) {
            uint256 id = ++totalSupply;
            _owners[id] = minter;
            emit Transfer(address(0), minter, id);
        }
    }

    function getMintStats(address minter) external view returns (uint256, uint256, uint256) {
        return (_numMinted[minter], totalSupply, maxSupply);
    }

    function ownerOf(uint256 tokenId) public view returns (address holder) {
        holder = _owners[tokenId];
        require(holder != address(0), "no such token");
    }

    // Only the holder can move their own token (no approvals in this test contract).
    function transferFrom(address from, address to, uint256 tokenId) external {
        require(msg.sender == from && ownerOf(tokenId) == from, "not your token");
        require(to != address(0), "no burning");
        _owners[tokenId] = to;
        balanceOf[from] -= 1;
        balanceOf[to] += 1;
        emit Transfer(from, to, tokenId);
    }
}

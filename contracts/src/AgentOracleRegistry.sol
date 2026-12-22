// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPrimusZKTLS, Attestation} from "./interfaces/IPrimusZKTLS.sol";

/// @title AgentOracleRegistry
/// @notice Verifies Primus zkTLS attestations on-chain and anchors immutable oracle records.
contract AgentOracleRegistry {
    struct OracleRecord {
        bytes32 proofHash;
        address submitter;
        address recipient;
        string feedId;
        string sourceUrl;
        string extractedValue;
        uint64 attestedAt;
        uint64 anchoredAt;
    }

    IPrimusZKTLS public immutable primusVerifier;

    mapping(bytes32 => OracleRecord) private _records;
    bytes32[] private _proofHashes;

    uint256 public constant MAX_FEED_ID_LENGTH = 128;
    uint256 public constant MAX_VALUE_LENGTH = 512;
    uint256 public constant MAX_PAGE_LIMIT = 100;

    error ZeroVerifierAddress();
    error AlreadyAnchored(bytes32 proofHash);
    error EmptyFeedId();
    error FeedIdTooLong(uint256 length);
    error ExtractedValueTooLong(uint256 length);

    event AttestationAnchored(
        bytes32 indexed proofHash,
        address indexed submitter,
        address indexed recipient,
        string feedId,
        string sourceUrl,
        string extractedValue,
        uint64 attestedAt,
        uint64 anchoredAt
    );

    constructor(address _primusVerifier) {
        if (_primusVerifier == address(0)) revert ZeroVerifierAddress();
        primusVerifier = IPrimusZKTLS(_primusVerifier);
    }

    /// @notice Deterministic hash of an attestation's core claim fields.
    function computeProofHash(Attestation calldata att) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                att.recipient,
                att.request.url,
                att.request.header,
                att.request.method,
                att.request.body,
                att.data,
                att.timestamp
            )
        );
    }

    /// @notice Verifies a Primus zkTLS attestation via primusVerifier and anchors it on-chain.
    function anchorAttestation(
        Attestation calldata att,
        string calldata feedId,
        string calldata extractedValue
    ) external returns (bytes32 proofHash) {
        uint256 feedLen = bytes(feedId).length;
        if (feedLen == 0) revert EmptyFeedId();
        if (feedLen > MAX_FEED_ID_LENGTH) revert FeedIdTooLong(feedLen);

        uint256 valLen = bytes(extractedValue).length;
        if (valLen > MAX_VALUE_LENGTH) revert ExtractedValueTooLong(valLen);

        // Cryptographic verification via official Primus verifier (reverts if invalid).
        primusVerifier.verifyAttestation(att);

        proofHash = computeProofHash(att);
        if (_records[proofHash].anchoredAt != 0) {
            revert AlreadyAnchored(proofHash);
        }

        uint64 nowTs = uint64(block.timestamp);
        _records[proofHash] = OracleRecord({
            proofHash: proofHash,
            submitter: msg.sender,
            recipient: att.recipient,
            feedId: feedId,
            sourceUrl: att.request.url,
            extractedValue: extractedValue,
            attestedAt: att.timestamp,
            anchoredAt: nowTs
        });
        _proofHashes.push(proofHash);

        emit AttestationAnchored(
            proofHash,
            msg.sender,
            att.recipient,
            feedId,
            att.request.url,
            extractedValue,
            att.timestamp,
            nowTs
        );
    }

    /// @notice Returns the stored OracleRecord for a given proofHash (anchoredAt == 0 if absent).
    function getRecord(bytes32 proofHash) external view returns (OracleRecord memory) {
        return _records[proofHash];
    }

    /// @notice Returns true if the proofHash has been anchored.
    function isAnchored(bytes32 proofHash) external view returns (bool) {
        return _records[proofHash].anchoredAt != 0;
    }

    /// @notice Total number of anchored oracle attestations.
    function totalRecords() external view returns (uint256) {
        return _proofHashes.length;
    }

    /// @notice Returns up to `limit` most recently anchored records (newest first).
    function getRecentRecords(uint256 limit) external view returns (OracleRecord[] memory items) {
        uint256 total = _proofHashes.length;
        if (total == 0 || limit == 0) {
            return new OracleRecord[](0);
        }
        uint256 capped = limit > MAX_PAGE_LIMIT ? MAX_PAGE_LIMIT : limit;
        uint256 count = capped > total ? total : capped;
        items = new OracleRecord[](count);
        for (uint256 i = 0; i < count; i++) {
            bytes32 hash = _proofHashes[total - 1 - i];
            items[i] = _records[hash];
        }
    }
}

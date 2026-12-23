// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPrimusZKTLS, Attestation} from "./interfaces/IPrimusZKTLS.sol";

/// @title AgentOracleRegistry
/// @notice Verifies Primus zkTLS attestations on-chain and anchors immutable oracle records.
/// @dev `feedId` is derived from the attested URL so a proof cannot be filed under a mismatched label.
///      `extractedValue` must equal the JSON field named by the attestation's sole `reponseResolve` key.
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

    string public constant FEED_OKX_BTC = "okx-btc-spot";
    string public constant FEED_OKX_ETH = "okx-eth-spot";
    string public constant FEED_OKX_SOL = "okx-sol-spot";
    string public constant FEED_GITHUB_STARS = "github-repo-stars";
    string public constant FEED_CUSTOM = "custom-https-json";

    string public constant URL_OKX_BTC = "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT";
    string public constant URL_OKX_ETH = "https://www.okx.com/api/v5/market/ticker?instId=ETH-USDT";
    string public constant URL_OKX_SOL = "https://www.okx.com/api/v5/market/ticker?instId=SOL-USDT";
    string public constant URL_GITHUB_PREFIX = "https://api.github.com/repos/";

    error ZeroVerifierAddress();
    error AlreadyAnchored(bytes32 proofHash);
    error EmptyFeedId();
    error FeedIdTooLong(uint256 length);
    error FeedIdUrlMismatch(string provided, string expected);
    error EmptySourceUrl();
    error ExtractedValueTooLong(uint256 length);
    error ExtractedValueNotAttested();
    error MissingResponseResolve();
    error EmptyResolveKey();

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

    /// @notice Canonical feed label for an attested request URL.
    /// @dev Known presets map to fixed ids. GitHub `/repos/{owner}/{repo}` maps to github-repo-stars.
    ///      Every other non-empty URL maps to custom-https-json, including lookalike OKX/GitHub URLs.
    function resolveFeedId(string memory url) public pure returns (string memory) {
        bytes memory u = bytes(url);
        if (u.length == 0) revert EmptySourceUrl();
        if (_eq(u, bytes(URL_OKX_BTC))) return FEED_OKX_BTC;
        if (_eq(u, bytes(URL_OKX_ETH))) return FEED_OKX_ETH;
        if (_eq(u, bytes(URL_OKX_SOL))) return FEED_OKX_SOL;
        if (_isGithubRepoUrl(u)) return FEED_GITHUB_STARS;
        return FEED_CUSTOM;
    }

    /// @notice Deterministic hash of an attestation's core claim fields, including the URL-derived feedId.
    function computeProofHash(Attestation calldata att) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                att.recipient,
                att.request.url,
                att.request.header,
                att.request.method,
                att.request.body,
                att.data,
                att.timestamp,
                resolveFeedId(att.request.url)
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

        string memory expectedFeedId = resolveFeedId(att.request.url);
        if (!_eq(bytes(feedId), bytes(expectedFeedId))) {
            revert FeedIdUrlMismatch(feedId, expectedFeedId);
        }

        uint256 valLen = bytes(extractedValue).length;
        if (valLen > MAX_VALUE_LENGTH) revert ExtractedValueTooLong(valLen);
        if (!_extractedValueMatchesResolvedKey(att, extractedValue)) revert ExtractedValueNotAttested();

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
            feedId: expectedFeedId,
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
            expectedFeedId,
            att.request.url,
            extractedValue,
            att.timestamp,
            nowTs
        );
    }

    /// @dev `extractedValue` must equal the decoded JSON value of the single requested resolve key.
    function _extractedValueMatchesResolvedKey(
        Attestation calldata att,
        string calldata extractedValue
    ) private pure returns (bool) {
        if (att.reponseResolve.length != 1) revert MissingResponseResolve();
        string memory keyName = att.reponseResolve[0].keyName;
        if (bytes(keyName).length == 0) revert EmptyResolveKey();
        if (bytes(extractedValue).length == 0) return false;

        (bool found, string memory fieldValue) = _extractJsonField(bytes(att.data), bytes(keyName));
        if (!found) return false;
        return _eq(bytes(fieldValue), bytes(extractedValue));
    }

    /// @dev Locate `"key"` as an object key and return its decoded JSON value.
    ///      Duplicate keys are rejected. Nested objects/arrays are not accepted as oracle values.
    function _extractJsonField(bytes memory data, bytes memory key)
        private
        pure
        returns (bool found, string memory value)
    {
        uint256 h = data.length;
        uint256 klen = key.length;
        if (klen == 0 || h < klen + 4) return (false, "");

        uint256 matches = 0;
        string memory decoded;

        for (uint256 i = 0; i + klen + 1 < h; i++) {
            if (data[i] != '"') continue;
            bool keyMatch = true;
            for (uint256 j = 0; j < klen; j++) {
                if (data[i + 1 + j] != key[j]) {
                    keyMatch = false;
                    break;
                }
            }
            if (!keyMatch) continue;
            if (data[i + 1 + klen] != '"') continue;
            if (!_isJsonKeyPosition(data, i)) continue;

            uint256 colonAt = _skipWs(data, i + 2 + klen);
            if (colonAt >= h || data[colonAt] != ":") continue;

            uint256 valueAt = _skipWs(data, colonAt + 1);
            (bool ok, string memory parsed) = _readJsonScalar(data, valueAt);
            if (!ok) return (false, "");

            matches++;
            if (matches > 1) return (false, "");
            decoded = parsed;
        }

        if (matches != 1) return (false, "");
        return (true, decoded);
    }

    function _isJsonKeyPosition(bytes memory data, uint256 quoteAt) private pure returns (bool) {
        if (quoteAt == 0) return false;
        uint256 i = quoteAt;
        while (i > 0) {
            i--;
            bytes1 c = data[i];
            if (c == " " || c == "\t" || c == "\n" || c == "\r") continue;
            return c == "{" || c == ",";
        }
        return false;
    }

    function _readJsonScalar(bytes memory data, uint256 start)
        private
        pure
        returns (bool ok, string memory value)
    {
        uint256 h = data.length;
        if (start >= h) return (false, "");

        if (data[start] == '"') {
            bytes memory buf = new bytes(h - start);
            uint256 n = 0;
            uint256 i = start + 1;
            while (i < h) {
                bytes1 c = data[i];
                if (c == '"') {
                    uint256 afterQuote = _skipWs(data, i + 1);
                    if (afterQuote != h && data[afterQuote] != "," && data[afterQuote] != "}" && data[afterQuote] != "]") {
                        return (false, "");
                    }
                    bytes memory out = new bytes(n);
                    for (uint256 j = 0; j < n; j++) out[j] = buf[j];
                    return (true, string(out));
                }
                if (c == "\\") {
                    if (i + 1 >= h) return (false, "");
                    bytes1 esc = data[i + 1];
                    if (esc == '"' || esc == "\\" || esc == "/") {
                        buf[n++] = esc;
                    } else if (esc == "n") {
                        buf[n++] = 0x0a;
                    } else if (esc == "t") {
                        buf[n++] = 0x09;
                    } else if (esc == "r") {
                        buf[n++] = 0x0d;
                    } else {
                        return (false, "");
                    }
                    i += 2;
                    continue;
                }
                buf[n++] = c;
                i++;
            }
            return (false, "");
        }

        uint256 end = start;
        while (end < h && !_isJsonValueTerminator(data[end])) end++;
        if (end == start) return (false, "");
        bytes memory lit = new bytes(end - start);
        for (uint256 j = 0; j < lit.length; j++) lit[j] = data[start + j];
        if (!_isJsonLiteral(lit)) return (false, "");
        uint256 afterLiteral = _skipWs(data, end);
        if (afterLiteral != h && data[afterLiteral] != "," && data[afterLiteral] != "}" && data[afterLiteral] != "]") {
            return (false, "");
        }
        return (true, string(lit));
    }

    function _isJsonValueTerminator(bytes1 c) private pure returns (bool) {
        return c == "," || c == "}" || c == "]" || c == " " || c == "\t" || c == "\n" || c == "\r";
    }

    function _isJsonLiteral(bytes memory v) private pure returns (bool) {
        if (_eq(v, bytes("true")) || _eq(v, bytes("false")) || _eq(v, bytes("null"))) {
            return true;
        }
        bool digitSeen = false;
        for (uint256 i = 0; i < v.length; i++) {
            bytes1 c = v[i];
            if (c >= "0" && c <= "9") {
                digitSeen = true;
            } else if (!(c == "-" || c == "+" || c == "." || c == "e" || c == "E")) {
                return false;
            }
        }
        return digitSeen;
    }

    function _skipWs(bytes memory data, uint256 i) private pure returns (uint256) {
        uint256 h = data.length;
        while (i < h && (data[i] == " " || data[i] == "\t" || data[i] == "\n" || data[i] == "\r")) {
            i++;
        }
        return i;
    }

    function _isGithubRepoUrl(bytes memory url) private pure returns (bool) {
        bytes memory prefix = bytes(URL_GITHUB_PREFIX);
        if (url.length <= prefix.length + 2) return false;
        for (uint256 i = 0; i < prefix.length; i++) {
            if (url[i] != prefix[i]) return false;
        }

        uint256 slashAt = 0;
        uint256 slashes = 0;
        for (uint256 i = prefix.length; i < url.length; i++) {
            bytes1 c = url[i];
            if (c == "/") {
                slashes++;
                slashAt = i;
                if (slashes > 1) return false;
            } else if (!_isGithubSlugChar(c)) {
                return false;
            }
        }
        if (slashes != 1) return false;

        uint256 ownerLen = slashAt - prefix.length;
        uint256 repoLen = url.length - slashAt - 1;
        if (ownerLen == 0 || ownerLen > 100 || repoLen == 0 || repoLen > 100) return false;
        if (_isDotSlug(url, prefix.length, ownerLen) || _isDotSlug(url, slashAt + 1, repoLen)) return false;
        return true;
    }

    function _isGithubSlugChar(bytes1 c) private pure returns (bool) {
        return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c == "_" || c == "."
            || c == "-";
    }

    function _isDotSlug(bytes memory url, uint256 start, uint256 len) private pure returns (bool) {
        if (len == 1 && url[start] == ".") return true;
        if (len == 2 && url[start] == "." && url[start + 1] == ".") return true;
        return false;
    }

    function _eq(bytes memory a, bytes memory b) private pure returns (bool) {
        return keccak256(a) == keccak256(b);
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

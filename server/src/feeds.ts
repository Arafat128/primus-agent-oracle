/** Canonical feed binding shared with AgentOracleRegistry.resolveFeedId. */

export const FEED_OKX_BTC = "okx-btc-spot";
export const FEED_OKX_ETH = "okx-eth-spot";
export const FEED_OKX_SOL = "okx-sol-spot";
export const FEED_GITHUB_STARS = "github-repo-stars";
export const FEED_CUSTOM = "custom-https-json";

export const URL_OKX_BTC = "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT";
export const URL_OKX_ETH = "https://www.okx.com/api/v5/market/ticker?instId=ETH-USDT";
export const URL_OKX_SOL = "https://www.okx.com/api/v5/market/ticker?instId=SOL-USDT";
export const URL_GITHUB_PREFIX = "https://api.github.com/repos/";

const GITHUB_SLUG_RE = /^[a-zA-Z0-9_.-]{1,100}$/;

export const PRESET_HOSTS: Record<string, string> = {
  [FEED_OKX_BTC]: "www.okx.com",
  [FEED_OKX_ETH]: "www.okx.com",
  [FEED_OKX_SOL]: "www.okx.com",
  [FEED_GITHUB_STARS]: "api.github.com",
};

function isGithubRepoUrl(url: string): boolean {
  if (!url.startsWith(URL_GITHUB_PREFIX)) return false;
  const rest = url.slice(URL_GITHUB_PREFIX.length);
  const parts = rest.split("/");
  if (parts.length !== 2) return false;
  const [owner, repo] = parts;
  if (!GITHUB_SLUG_RE.test(owner) || !GITHUB_SLUG_RE.test(repo)) return false;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return false;
  return true;
}

/// Canonical feed label for an attested request URL. Must match AgentOracleRegistry.resolveFeedId.
export function resolveFeedId(url: string): string {
  if (!url) {
    throw new Error("Attested URL is required to resolve feedId");
  }
  if (url === URL_OKX_BTC) return FEED_OKX_BTC;
  if (url === URL_OKX_ETH) return FEED_OKX_ETH;
  if (url === URL_OKX_SOL) return FEED_OKX_SOL;
  if (isGithubRepoUrl(url)) return FEED_GITHUB_STARS;
  return FEED_CUSTOM;
}

export function expectedPresetHost(presetId: string): string | undefined {
  return PRESET_HOSTS[presetId];
}

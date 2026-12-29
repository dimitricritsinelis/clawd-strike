import config from "../../vercel.json";

// Keep the browser security policy identical on static and dynamic responses.
export function responseHeaders(revision: string): [string, string][] {
  const shared = config.headers.find(rule => rule.source === "/(.*)");
  if (!shared) throw new Error("Missing shared security headers");
  return [
    ...shared.headers.map(({ key, value }): [string, string] => [key, value]),
    ["X-Robots-Tag", "noindex, nofollow"],
    ["X-Clawd-Revision", revision],
  ];
}

export function assetHeaders(revision: string): string {
  return [
    "/*",
    ...responseHeaders(revision).map(([key, value]) => "  " + key + ": " + value),
    "/build/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "/assets/models/environment/bazaar/facades/textures/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
  ].join("\n");
}

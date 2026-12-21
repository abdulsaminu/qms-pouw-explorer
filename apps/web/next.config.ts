import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  // Workspace packages ship TypeScript source.
  transpilePackages: ["@qms-pouw/qms-data", "@qms-pouw/qubo-engine", "@qms-pouw/qubo-proxy"],
  webpack(cfg) {
    // Package sources import "./x.js" that resolve to "./x.ts".
    cfg.resolve ??= {};
    cfg.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"] };
    return cfg;
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "x-content-type-options", value: "nosniff" },
          { key: "referrer-policy", value: "strict-origin-when-cross-origin" },
          { key: "x-frame-options", value: "DENY" },
        ],
      },
    ];
  },
};
export default config;

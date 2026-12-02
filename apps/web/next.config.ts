import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  transpilePackages: ["@workspace/ui", "@caidlc/catalog", "@caidlc/core", "@caidlc/membership", "@caidlc/space"],
  serverExternalPackages: ["pg", "unpdf"],
  turbopack: {
    rules: {
      "*.ts": {
        loaders: ["./lib/import-rewrite-loader.cjs"],
      },
      "*.tsx": {
        loaders: ["./lib/import-rewrite-loader.cjs"],
      },
    },
  },
}

export default nextConfig

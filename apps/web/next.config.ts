import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@strike/quant", "@strike/data", "@strike/chain"],
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        net: false,
        tls: false,
        crypto: false,
        path: false,
        os: false,
      };
    }
    return config;
  },
};

export default nextConfig;

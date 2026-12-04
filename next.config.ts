import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    return [
      {
        source: "/admin/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value:
              "frame-src 'self' https://production-sfo.browserless.io https://production-lon.browserless.io https://production-ams.browserless.io https://*.browserless.io",
          },
        ],
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/admin/jarvis",
        destination: "/admin/chat",
        permanent: true,
      },
      {
        source: "/admin/today",
        destination: "/admin",
        permanent: true,
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

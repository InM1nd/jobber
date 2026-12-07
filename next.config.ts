import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ['127.0.0.1'],
  devIndicators: false,
  cacheComponents: true,
  serverExternalPackages: ['unpdf', '@prisma/client'],
  partialPrefetching: true,
  experimental: {
    // Keep visited tabs in the client cache so switching back is instant.
    staleTimes: { dynamic: 60, static: 300 },
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          // Only our own pages and Telegram Web may frame the app (clickjacking). Native Telegram apps use a webview, not a frame.
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org; base-uri 'self'; object-src 'none'" },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // The MCP URL carries a token in its path: never send URLs to other sites.
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
        ],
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

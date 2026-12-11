import type { NextConfig } from 'next';

const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:4000';

/**
 * The browser only ever talks to this Next.js origin. /api/* is proxied to the
 * Express backend, so the session cookie is first-party and no CORS is needed.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  experimental: {
    // Answer generation (retrieval + LLM) can take longer than the 30s default.
    proxyTimeout: 120_000,
    // Uploads go through the /api rewrite; Next truncates proxied bodies at
    // 10 MB by default. Must exceed the backend's MAX_UPLOAD_MB (25) plus
    // multipart overhead, otherwise large uploads hang.
    proxyClientMaxBodySize: '30mb',
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${backendUrl}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
        ],
      },
    ];
  },
};

export default nextConfig;

import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// When introducing a strict Content-Security-Policy header here, preserve Stripe Elements &
// Cloudflare Turnstile origins so payment iframes and bot verification keep functioning:
// - script-src: https://js.stripe.com https://challenges.cloudflare.com
// - frame-src:  https://js.stripe.com https://hooks.stripe.com https://challenges.cloudflare.com
// - connect-src: https://api.stripe.com
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ...(isProd
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  experimental: {
    agentUpgrade: "security",
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'https',
        hostname: 'via.placeholder.com',
      },
      {
        protocol: 'https',
        hostname: 'irudmgjuehnztbubtnjp.supabase.co',
      },
    ],
  },
};

export default nextConfig;

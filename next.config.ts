import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // postgres.js opens TCP sockets, so it must stay a server-side external package.
  serverExternalPackages: ["postgres"],
  // Basic hardening on every response: no MIME sniffing, no framing by other sites, and
  // no referrer sent elsewhere (a customer's chat link carries their private token).
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default nextConfig;

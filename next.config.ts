import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // postgres.js opens TCP sockets, so it must stay a server-side external package.
  serverExternalPackages: ["postgres"],
};

export default nextConfig;

import type { NextConfig } from "next";
import { validateProductionOrigins } from "./src/server/origins";

if (process.env.VERCEL_ENV === "production") {
  validateProductionOrigins(process.env);
}

const nextConfig: NextConfig = {};

export default nextConfig;

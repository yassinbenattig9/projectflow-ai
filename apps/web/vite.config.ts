/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { previewSite, site } from "./scripts/site";

// error reports carry the deployed commit (Vercel sets this at build time)
process.env.VITE_RELEASE ??= process.env.VERCEL_GIT_COMMIT_SHA ?? "dev";

export default defineConfig(({ command, mode }) => {
  // the demo seats' password never reaches a bundle that talks to a real database, whatever the env files say
  if (command === "build" && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(loadEnv(mode, process.cwd(), "VITE_").VITE_SUPABASE_URL ?? "")) process.env.VITE_DEMO_PASSWORD = "";
  return {
  plugins: [react(), tailwindcss(), site(), previewSite()],
  server: { port: 5173 },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // charts: only the report and dashboard pages import these, so this chunk loads with them
            { name: "charts", test: /node_modules\/.*\/(recharts|d3-[a-z-]+|victory-vendor|@reduxjs|react-redux|redux|reselect|immer|decimal\.js-light|internmap)\//, includeDependenciesRecursively: false },
            // startup vendors: split from the entry so they cache across deploys and download in parallel
            { name: "react", test: /node_modules\/.*\/(react|react-dom|scheduler|react-router|react-router-dom|cookie|set-cookie-parser)\//, priority: 10 },
            { name: "supabase", test: /node_modules\/.*\/(@supabase\/[a-z-]+|iceberg-js|tslib)\//, priority: 10 },
            { name: "query", test: /node_modules\/.*\/@tanstack\//, priority: 10 },
          ],
        },
      },
    },
  },
  test: { setupFiles: "src/test-setup.ts", include: ["src/**/*.test.{ts,tsx}"], env: { VITE_SUPABASE_URL: "http://localhost:54321", VITE_SUPABASE_ANON_KEY: "test-anon-key" } },
};
});

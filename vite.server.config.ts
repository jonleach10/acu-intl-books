// Builds the installed app's server (#78, Q4 (a)): Vite's SSR build of src/app/server/main.ts into dist/server/index.js,
// which a release runs with plain node (npm run app:build-server). Dependencies stay external: the release carries
// production node_modules. Not minified and no source maps, so a problem report's stack trace reads as the source.

import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  // No public folder and no .env files: the server bundle holds our code only.
  publicDir: false,
  envDir: false,
  build: {
    ssr: resolve(import.meta.dirname, "src/app/server/main.ts"),
    outDir: resolve(import.meta.dirname, "dist/server"),
    emptyOutDir: true,
    target: "node22",
    minify: false,
    sourcemap: false,
    rolldownOptions: {
      output: { entryFileNames: "index.js", chunkFileNames: "[name]-[hash].js" },
    },
  },
});

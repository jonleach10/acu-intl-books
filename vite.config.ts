// Builds the local app's screens (src/app/web) into dist/app, which the server sends (npm run app:build).

import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: resolve(import.meta.dirname, "src/app/web"),
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, "dist/app"),
    emptyOutDir: true,
  },
});

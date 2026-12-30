// The release's screens build (#78): npm run app:build's config (vite.config.ts), with the third-party code split into
// its own vendor chunk. The release check scans our own screens' code for real data's shapes, and React's bit flags
// (such as 1073741823) are long digit runs; split out, React's code is third-party, as node_modules is (check.ts).
// A chunk goes in third-party/ only when every module in it comes from node_modules or is the bundler's own runtime
// (its CommonJS helpers, which join React's chunk), so no name of ours, such as a vendor-rules.ts loaded with import(),
// can put our code there. The screens behave the same: only the chunks differ.

import { mergeConfig } from "vite";
import screens from "../../vite.config";

const NODE_MODULES = /[\\/]node_modules[\\/]/;
/** Rolldown's runtime module: the bundler's code, not ours. */
const BUNDLER_RUNTIME = "\0rolldown/runtime.js";

const thirdParty = (id: string): boolean => NODE_MODULES.test(id) || id === BUNDLER_RUNTIME;

export default mergeConfig(screens, {
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: { groups: [{ name: "vendor", test: NODE_MODULES }] },
        chunkFileNames: (chunk: { moduleIds: readonly string[] }) =>
          chunk.moduleIds.some((id) => NODE_MODULES.test(id)) && chunk.moduleIds.every(thirdParty)
            ? "third-party/[name]-[hash].js"
            : "assets/[name]-[hash].js",
      },
    },
  },
});

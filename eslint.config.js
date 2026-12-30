import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

export default tseslint.config(
  // .claude/worktrees/ holds agent worktrees: full repo copies with their own tsconfig.
  {
    ignores: [
      "node_modules/",
      "downloads/",
      "fixtures-private/",
      ".profiles/",
      ".claude/worktrees/",
      "dist/",
      // Output of the sandbox and the release dry run: built bundles, not our source.
      "sandbox-output/",
      "release-output/",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
);

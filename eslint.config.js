// @ts-check
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores([
    "node_modules/",
    ".wrangler/",
    "dist/",
    "coverage/",
    "worker-configuration.d.ts",
    // Agent worktrees live at .claude/worktrees/<name>/ with their own copies of the repo.
    ".claude/",
  ]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          // Root config files are not part of a tsconfig project.
          allowDefaultProject: ["*.ts"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
    },
  },
  {
    // Plain JS config files: no type information (and no Node types) available.
    files: ["**/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },
);

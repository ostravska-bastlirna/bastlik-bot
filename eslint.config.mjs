import parser from "@typescript-eslint/parser";
import plugin from "@typescript-eslint/eslint-plugin";
export default [
  { ignores: ["node_modules/**", "dist/**", "data/**", ".pnpm-store/**"] },
  {
    files: ["**/*.ts"],
    languageOptions: { parser },
    plugins: { "@typescript-eslint": plugin },
    rules: {
      ...plugin.configs.recommended.rules,
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
];

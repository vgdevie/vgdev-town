import eslintConfigPrettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/pkg/**",
      "**/target/**",
      "**/.vite/**",
      "**/.pwa-test-a/**",
      "**/.pwa-test-c/**",
      "**/.pwa-test-native/**",
      "**/pwa-report/**",
      "**/playwright-report/**",
      "**/test-results/**",
    ],
  },
  ...tseslint.configs.recommended,
  eslintConfigPrettier,
);

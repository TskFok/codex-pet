import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// 与 tsc 的 noUnusedLocals 约定一致：下划线前缀表示有意不使用。
const UNUSED_VARS = {
  argsIgnorePattern: '^_',
  caughtErrorsIgnorePattern: '^_',
  varsIgnorePattern: '^_',
};

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/node_modules/',
    '.planning/',
    '.pnpm-store/',
    '.superpowers/',
    'apps/desktop/src-tauri/',
    'diagnostics/',
    'docs/',
    'integrations/deepseek-harness/prepared/',
    'pet-output/',
    'target/',
  ]),
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  {
    rules: {
      // 先声明、后赋值并被更早创建的闭包读取的变量不能合并成 const，否则会触发暂时性死区。
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
      'no-unused-vars': ['error', UNUSED_VARS],
    },
  },
  {
    files: ['**/*.{ts,mts}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        project: [
          'apps/desktop/tsconfig.json',
          'integrations/deepseek-harness/tsconfig.json',
          'integrations/deepseek-harness/tsconfig.client.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', UNUSED_VARS],
      // three.js 的 Mesh 与几何体泛型默认为 any，这组规则在渲染代码里只会产生噪音。
      // 显式书写的 any 仍由 no-explicit-any 拦截。
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
  {
    files: ['**/*.test.ts', '**/*-test-fixture.ts', '**/*-test-support.ts'],
    rules: {
      // 测试替身需要匹配异步接口，也会直接取出原型方法做断言。
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  prettier,
);

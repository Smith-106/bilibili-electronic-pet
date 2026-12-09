import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['coverage/**', 'dist/**', 'node_modules/**', 'package-lock.json', 'public/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.es2022,
        ...globals.node,
      },
    },
  },
  {
    files: ['**/*.ts'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.es2022,
        ...globals.node,
      },
    },
    rules: {
      'no-undef': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      // L9 legal red-line code-layer enforce (TASK-006): captcha/slider/bypass code MUST NEVER
      // be added. The bot does not implement打码平台 (captcha-solving platforms), 绕滑块
      // (slider bypass), or any anti-antirisk evasion. This rule fails the build on any
      // identifier matching captcha|slider|bypass, preventing accidental introduction.
      'no-restricted-syntax': [
        'error',
        {
          selector: "Identifier[name=/^(captcha|slider|bypass)$/i]",
          message:
            'Legal red-line (L9): captcha/slider/bypass identifiers are forbidden — the bot must not implement captcha-solving, slider-bypass, or any anti-antirisk evasion. See TASK-006.',
        },
      ],
    },
  },
  {
    // ISS-011: 禁止在 src/** 直接对 process.env 做无界 parseInt/parseFloat/Number 解析，
    // 以及禁止在 HTTP 响应 .send() 中透传 err/error.message（CWE-209）。
    files: ['src/**/*.ts'],
    ignores: ['src/lib/env-parse.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "Identifier[name=/^(captcha|slider|bypass)$/i]",
          message:
            'Legal red-line (L9): captcha/slider/bypass identifiers are forbidden — the bot must not implement captcha-solving, slider-bypass, or any anti-antirisk evasion. See TASK-006.',
        },
        {
          selector:
            'CallExpression[callee.name=/^(parseInt|parseFloat|Number)$/] MemberExpression[object.object.name="process"][object.property.name="env"]',
          message:
            'ISS-011: Use bounded parseEnvInt / parseEnvFloat / parseOptionalEnvInt from lib/env-parse.ts instead of raw parseInt/parseFloat/Number on process.env.',
        },
        {
          selector:
            'CallExpression[callee.object.name="Number"][callee.property.name=/^(parseInt|parseFloat)$/] MemberExpression[object.object.name="process"][object.property.name="env"]',
          message:
            'ISS-011: Use bounded parseEnvInt / parseEnvFloat / parseOptionalEnvInt from lib/env-parse.ts instead of raw Number.parseInt/parseFloat on process.env.',
        },
        {
          selector:
            'CallExpression[callee.property.name="send"] MemberExpression[object.name=/^(err|error)$/i][property.name="message"]',
          message:
            'ISS-011 (CWE-209): Do not leak raw err.message / error.message directly inside HTTP reply.send(). Return a normalized safe error code.',
        },
      ],
    },
  },
  {
    // ISS-008: 禁止在 src/**/*.ts 直接调用 console.*，统一通过 src/lib/logger.ts 输出脱敏结构化日志。
    files: ['src/**/*.ts'],
    ignores: ['src/lib/logger.ts'],
    rules: {
      'no-console': 'error',
    },
  },
  {
    files: ['test/**/*.{js,ts}'],
    languageOptions: {
      globals: {
        ...globals.vitest,
      },
    },
  },
);

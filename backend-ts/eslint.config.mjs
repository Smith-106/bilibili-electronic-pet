import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Reusable AST selector groups so Flat Config blocks compose cleanly without clobbering
// L9 legal red-line or ISS-011 CWE-209 rules when adding per-layer / per-file rules.
const LEGAL_REDLINE_SELECTORS = [
  {
    selector: 'Identifier[name=/^(captcha|slider|bypass)$/i]',
    message:
      'Legal red-line (L9): captcha/slider/bypass identifiers are forbidden — the bot must not implement captcha-solving, slider-bypass, or any anti-antirisk evasion. See TASK-006.',
  },
];

const ISS_011_BASE_SELECTORS = [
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
];

// W2-02 Bypass (c): Indirect process.env parsing (destructuring, aliasing, or parsing env-named identifiers).
const INDIRECT_ENV_SELECTORS = [
  {
    selector: 'VariableDeclarator[id.type="ObjectPattern"][init.object.name="process"][init.property.name="env"]',
    message:
      'W2-02 (ISS-011): Do not destructure process.env directly; read specific keys and parse numbers/booleans via lib/env-parse.ts.',
  },
  {
    selector: 'VariableDeclarator[init.type="MemberExpression"][init.object.name="process"][init.property.name="env"]',
    message:
      'W2-02 (ISS-011): Do not alias process.env into a local variable; read specific keys and parse via lib/env-parse.ts.',
  },
  {
    selector:
      'CallExpression[callee.name=/^(parseInt|parseFloat|Number)$/] MemberExpression[object.name=/^(env|processEnv)$/i]',
    message:
      'W2-02 (ISS-011): Use bounded parseEnvInt / parseEnvFloat / parseOptionalEnvInt from lib/env-parse.ts instead of indirect parseInt/parseFloat/Number on env.*',
  },
  {
    selector:
      'CallExpression[callee.object.name="Number"][callee.property.name=/^(parseInt|parseFloat)$/] MemberExpression[object.name=/^(env|processEnv)$/i]',
    message:
      'W2-02 (ISS-011): Use bounded parseEnvInt / parseEnvFloat / parseOptionalEnvInt from lib/env-parse.ts instead of indirect Number.parseInt/parseFloat on env.*',
  },
  {
    selector:
      'CallExpression[callee.name=/^(parseInt|parseFloat|Number)$/] Identifier[name=/^(env|env[A-Z_].*|.*Env)$/]',
    message:
      'W2-02 (ISS-011): Do not parse env-derived variables with raw parseInt/parseFloat/Number; use lib/env-parse.ts helpers.',
  },
  {
    selector:
      'CallExpression[callee.object.name="Number"][callee.property.name=/^(parseInt|parseFloat)$/] Identifier[name=/^(env|env[A-Z_].*|.*Env)$/]',
    message:
      'W2-02 (ISS-011): Do not parse env-derived variables with raw Number.parseInt/parseFloat; use lib/env-parse.ts helpers.',
  },
];

// W2-02 Bypass (d): Missing-radix parseInt / Number.parseInt and local unbounded parseInteger helpers.
const PARSE_INT_RADIX_SELECTORS = [
  {
    selector: 'CallExpression[callee.name="parseInt"][arguments.length<2]',
    message: 'W2-02: parseInt() must always specify an explicit radix (second argument, e.g. 10).',
  },
  {
    selector: 'CallExpression[callee.object.name="Number"][callee.property.name="parseInt"][arguments.length<2]',
    message: 'W2-02: Number.parseInt() must always specify an explicit radix (second argument, e.g. 10).',
  },
];

const UNBOUNDED_PARSE_INTEGER_SELECTORS = [
  {
    selector: 'FunctionDeclaration[id.name="parseInteger"]',
    message:
      'W2-02: Do not define local unbounded parseInteger helpers; use bounded parseEnvInt / parseOptionalEnvInt from lib/env-parse.ts.',
  },
  {
    selector: 'VariableDeclarator[id.name="parseInteger"]',
    message:
      'W2-02: Do not define local unbounded parseInteger helpers; use bounded parseEnvInt / parseOptionalEnvInt from lib/env-parse.ts.',
  },
  {
    selector: 'CallExpression[callee.name="parseInteger"]',
    message:
      'W2-02: Do not call unbounded parseInteger helpers; use bounded parseEnvInt / parseOptionalEnvInt from lib/env-parse.ts.',
  },
];

// W2-02 Bypass (b): Raw fetch() outside lib/http-client.ts.
const RAW_FETCH_SELECTORS = [
  {
    selector: 'CallExpression[callee.name="fetch"]',
    message:
      'W2-02: Raw fetch() is forbidden outside lib/http-client.ts. Use httpRequest / fetchJson / fetchText from lib/http-client.ts.',
  },
  {
    selector: 'CallExpression[callee.object.name=/^(globalThis|global|window)$/][callee.property.name="fetch"]',
    message:
      'W2-02: Raw globalThis.fetch() is forbidden outside lib/http-client.ts. Use httpRequest / fetchJson / fetchText from lib/http-client.ts.',
  },
];

// W2-02 Bypass (a): Dynamic import() layer-boundary enforcement.
const LOWER_LAYER_DYNAMIC_IMPORT_SELECTORS = [
  {
    selector: 'ImportExpression[source.value=/(^|\\/)(server|routes)(\\/|$)/]',
    message: 'W2-02 (ISS-002): Lower layers must not dynamically import() from server/ or routes/.',
  },
  {
    selector: 'ImportExpression[source.type!="Literal"]',
    message: 'W2-02 (ISS-002): Dynamic import() with non-literal specifier is forbidden in lower layers.',
  },
];

const ROUTES_DYNAMIC_IMPORT_SELECTORS = [
  {
    selector: 'ImportExpression[source.value=/(^|\\/)(services|platforms)(\\/|$)|(^|\\/)lib\\/prisma/]',
    message: 'W2-02 (ISS-002): Routes must not dynamically import() services/, platforms/, or lib/prisma.',
  },
  {
    selector: 'ImportExpression[source.type!="Literal"]',
    message: 'W2-02 (ISS-002): Dynamic import() with non-literal specifier is forbidden in routes/.',
  },
];

const LOWER_LAYER_FILES = [
  'src/domain/**/*.ts',
  'src/lib/**/*.ts',
  'src/infra/**/*.ts',
  'src/app/**/*.ts',
  'src/platforms/**/*.ts',
  'src/services/**/*.ts',
  'src/workers/**/*.ts',
];

function buildSrcSyntaxRule({
  includeEnv = true,
  includeIndirectEnv = true,
  includeParseInteger = true,
  includeRawFetch = true,
  extraSelectors = [],
} = {}) {
  return [
    'error',
    ...LEGAL_REDLINE_SELECTORS,
    ...PARSE_INT_RADIX_SELECTORS,
    ...(includeEnv ? ISS_011_BASE_SELECTORS : []),
    ...(includeIndirectEnv ? INDIRECT_ENV_SELECTORS : []),
    ...(includeParseInteger ? UNBOUNDED_PARSE_INTEGER_SELECTORS : []),
    ...(includeRawFetch ? RAW_FETCH_SELECTORS : []),
    ...extraSelectors,
  ];
}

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
      'no-restricted-syntax': ['error', ...LEGAL_REDLINE_SELECTORS],
    },
  },
  {
    // ISS-011 + W2-02: Enforce explicit radix on parseInt, bounded env parsing, no raw fetch,
    // no unbounded local parseInteger helpers, and CWE-209 reply.send() hygiene across src/**.
    files: ['src/**/*.ts'],
    rules: {
      radix: 'error',
      'no-restricted-syntax': buildSrcSyntaxRule(),
    },
  },
  {
    // W2-02 Bypass (b): Ban bare global fetch across src/**/*.ts except unified HTTP client.
    files: ['src/**/*.ts'],
    ignores: [
      'src/lib/http-client.ts',
      'src/lib/outbound-url-guard.ts',
    ],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message:
            'W2-02: Raw fetch() is forbidden outside lib/http-client.ts. Use httpRequest / fetchJson / fetchText from lib/http-client.ts.',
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
    // ISS-002 + W2-02 Bypass (a): 严禁底层模块（domain/lib/infra/app/platforms/services/workers）
    // 静态或动态 import() 反向依赖 server/ 或 routes/。
    files: LOWER_LAYER_FILES,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/server/*', '../server/*', '../../server/*', '**/routes/*', '../routes/*', '../../routes/*'],
              message:
                'ISS-002: Lower layers must not import from server/ or routes/. Extract shared types into domain/contracts/ or lib/.',
            },
          ],
        },
      ],
      'no-restricted-syntax': buildSrcSyntaxRule({
        extraSelectors: LOWER_LAYER_DYNAMIC_IMPORT_SELECTORS,
      }),
    },
  },
  {
    // ISS-002 + W2-02 Bypass (a): 路由层禁止静态或动态 import() services/、platforms/ 或 lib/prisma，
    // 统一经 *RouteDependencies DI 注入。
    files: ['src/routes/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/services/*',
                '../services/*',
                '../../services/*',
                '**/platforms/*',
                '../platforms/*',
                '../../platforms/*',
                '**/lib/prisma*',
                '../lib/prisma*',
                '../../lib/prisma*',
              ],
              message:
                'ISS-002: Routes must not directly import services/, platforms/, or lib/prisma. Inject dependencies via *RouteDependencies (with server/route-defaults.ts fallbacks).',
            },
          ],
        },
      ],
      'no-restricted-syntax': buildSrcSyntaxRule({
        extraSelectors: ROUTES_DYNAMIC_IMPORT_SELECTORS,
      }),
    },
  },
  {
    // env-parse.ts implements the bounded process.env parser helpers.
    files: ['src/lib/env-parse.ts'],
    rules: {
      'no-restricted-syntax': buildSrcSyntaxRule({
        includeEnv: false,
        includeIndirectEnv: false,
        includeParseInteger: false,
        extraSelectors: LOWER_LAYER_DYNAMIC_IMPORT_SELECTORS,
      }),
    },
  },
  {
    // Unified HTTP client and URL guard are the sole permanent owners of raw fetch() access.
    files: ['src/lib/http-client.ts', 'src/lib/outbound-url-guard.ts'],
    rules: {
      'no-restricted-syntax': buildSrcSyntaxRule({
        includeRawFetch: false,
        extraSelectors: LOWER_LAYER_DYNAMIC_IMPORT_SELECTORS,
      }),
    },
  },
  {
    // Bounded parseInteger wrappers retained for compatibility / worker CLI config.
    files: ['src/workers/worker-main.ts'],
    rules: {
      'no-restricted-syntax': buildSrcSyntaxRule({
        includeParseInteger: false,
        extraSelectors: LOWER_LAYER_DYNAMIC_IMPORT_SELECTORS,
      }),
    },
  },
  {
    // Bounded parseInteger wrapper retained in normalizers-primitives.ts for __mainTesting compatibility.
    files: ['src/server/normalizers-primitives.ts'],
    rules: {
      'no-restricted-syntax': buildSrcSyntaxRule({
        includeParseInteger: false,
      }),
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

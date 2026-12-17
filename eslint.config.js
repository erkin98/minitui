// eslint.config.js
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import importPlugin from 'eslint-plugin-import';
import { BOUNDARY_ZONES, restrictedPathsRule } from './config/eslint-boundaries.js';
import {
  policyPlugin,
  EVAL_SRC_GLOBS,
  SOURCE_EXT,
  TEST_FILE_GLOBS,
  TEST_KIT_SRC_GLOBS,
} from './config/eslint-policy.js';

const noDynamicFunctionGlobal = [
  'error',
  {
    name: 'Function',
    message: 'Dynamic Function construction cannot hide a dependency or capability.',
  },
];

// The exec-moat import ban (only @minitui/exec may reach the subprocess / OS-sandbox / MCP capabilities).
const EXEC_MOAT_IMPORT_PATHS = [
  { name: 'child_process', message: 'Exec-moat: only @minitui/exec may import child_process.' },
  {
    name: 'node:child_process',
    message: 'Exec-moat: only @minitui/exec may import child_process.',
  },
  {
    name: '@anthropic-ai/sandbox-runtime',
    message: 'Exec-moat: only @minitui/exec may import the OS sandbox runtime.',
  },
  {
    name: '@modelcontextprotocol/client',
    message: 'Exec-moat: only @minitui/exec may import the MCP client.',
  },
];
const EXEC_MOAT_IMPORT_PATTERNS = [
  {
    group: ['@modelcontextprotocol/*', '@anthropic-ai/sandbox-runtime/*'],
    message: 'Exec-moat: only @minitui/exec may import MCP-client / OS-sandbox modules.',
  },
];
// The SDK wall (only @minitui/agent-core may import the model SDK — the parallel of the exec-moat).
// Banned everywhere the wide block below applies; agent-core is re-permitted by
// agentCoreImportRule (which drops these paths, keeping the exec-moat ones). Kept in the SAME
// no-restricted-imports rule as the exec-moat paths because ESLint flat config replaces (not merges) a
// repeated rule across overlapping file globs — two separate blocks would clobber each other's paths.
const AI_SDK_IMPORT_PATHS = [
  { name: 'ai', message: 'SDK wall: only @minitui/agent-core may import the model SDK (ai).' },
  {
    name: '@ai-sdk/anthropic',
    message: 'SDK wall: only @minitui/agent-core may import @ai-sdk/*.',
  },
  // The `ai/*` pattern below also matches this name, so the path only adds a second report with the
  // spawn-specific message (the registry's counted rows witness both entries). agent-core, which does not
  // carry this array, keeps its own entry for the same transport.
  {
    name: 'ai/mcp-stdio',
    message: 'The SDK stdio MCP transport spawns a child process: MCP belongs to @minitui/exec.',
  },
];
const AI_SDK_IMPORT_PATTERNS = [
  {
    group: ['@ai-sdk/*', 'ai/*'],
    message: 'SDK wall: only @minitui/agent-core may import @ai-sdk/* or ai/* modules.',
  },
];
// The SDK ships an MCP client that spawns processes, and MCP belongs to @minitui/exec. agent-core owns
// the SDK, so its rule bans the client by name; scripts/check-eslint-policy-fixtures.mjs enumerates the
// installed SDK's root exports and fails on an MCP export missing from this list.
const AI_MCP_IMPORT_NAMES = [
  'experimental_createMCPClient',
  'experimental_MCPClient',
  'experimental_MCPClientConfig',
  'MCPClientError',
  'MCPTransport',
];
// The renderer swap-boundary wall (only @minitui/renderer-ink + @minitui/cli may import React/Ink and the
// Ink renderer — the single place the declarative spec becomes a real terminal UI).
// @json-render/CORE is deliberately ABSENT (spec/catalog/renderer-core adopt it); only @json-render/INK
// (the React binding) is walled. Banned everywhere the wide block applies; rendererInkImportRule
// re-permits it for renderer-ink (and cli). Same-rule placement + the clobber note above apply.
const REACT_INK_IMPORT_PATHS = [
  { name: 'react', message: 'Swap boundary: only @minitui/renderer-ink + cli may import React.' },
  {
    name: 'react-dom',
    message: 'Swap boundary: only @minitui/renderer-ink + cli may import React.',
  },
  { name: 'ink', message: 'Swap boundary: only @minitui/renderer-ink + cli may import Ink.' },
  {
    name: '@json-render/ink',
    message: 'Swap boundary: only @minitui/renderer-ink + cli may import @json-render/ink.',
  },
];
const REACT_INK_IMPORT_PATTERNS = [
  {
    group: ['react/*'],
    message: 'Swap boundary: only @minitui/renderer-ink + cli may import React.',
  },
  { group: ['ink/*'], message: 'Swap boundary: only @minitui/renderer-ink + cli may import Ink.' },
  {
    group: ['react-dom/*'],
    message: 'Swap boundary: only @minitui/renderer-ink + cli may import React.',
  },
  // NOTE: the wall bans the REACT root `@json-render/ink` (in PATHS above) but NOT its `/server`
  // subpath — `@json-render/ink/server` is the deliberately React-FREE entry `@minitui/catalog` adopts
  // for its schema-bridge (a load-bearing non-renderer import). A `@json-render/ink/*` pattern here
  // would wrongly wall that off; the exact-root ban is what the swap boundary needs.
];

// Shared by both exec-moat capability blocks below (the widened glob over real code and
// the narrow list over the boundary-fixture files that exercise this wall) so the two
// stay identical by construction instead of by manual upkeep. The import ban carries BOTH the
// exec-moat paths and the SDK-wall paths (see AI_SDK_IMPORT_PATHS above).
const execMoatCapabilityRules = {
  'no-restricted-imports': [
    'error',
    {
      paths: [...EXEC_MOAT_IMPORT_PATHS, ...AI_SDK_IMPORT_PATHS, ...REACT_INK_IMPORT_PATHS],
      patterns: [
        ...EXEC_MOAT_IMPORT_PATTERNS,
        ...AI_SDK_IMPORT_PATTERNS,
        ...REACT_INK_IMPORT_PATTERNS,
      ],
    },
  ],
  'minitui/no-restricted-capability-load': 'error',
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-restricted-globals': noDynamicFunctionGlobal,
};

// @minitui/agent-core is the ONE package permitted the model SDK. Re-set no-restricted-imports (in a
// block placed AFTER the wide exec-moat block, so it wins for agent-core) to DROP the SDK-wall ban only —
// keeping child_process / MCP / sandbox AND React/Ink banned (agent-core is not a renderer and reaches
// execution only through the injected ToolDispatchPort, never a subprocess directly). Within the SDK
// itself only the `ai` root is adopted, and its own MCP client is banned by name.
const agentCoreImportRule = {
  'no-restricted-imports': [
    'error',
    {
      paths: [
        ...EXEC_MOAT_IMPORT_PATHS,
        ...REACT_INK_IMPORT_PATHS,
        {
          name: 'ai',
          importNames: AI_MCP_IMPORT_NAMES,
          message: 'The SDK MCP client spawns processes: MCP belongs to @minitui/exec.',
        },
        {
          name: 'ai/mcp-stdio',
          message:
            'The SDK stdio MCP transport spawns a child process: MCP belongs to @minitui/exec.',
        },
      ],
      patterns: [
        ...EXEC_MOAT_IMPORT_PATTERNS,
        ...REACT_INK_IMPORT_PATTERNS,
        { group: ['ai/*'], message: 'Only the ai root is adopted: no ai/* subpath.' },
      ],
    },
  ],
};

// @minitui/renderer-ink + @minitui/cli are the ONLY packages permitted React/Ink (the swap boundary).
// Re-set no-restricted-imports (AFTER the wide block, so it wins for them) to DROP the React/Ink ban only —
// keeping child_process / MCP / sandbox AND the model SDK banned (a renderer is not the exec moat and not
// the agent loop).
const rendererInkImportRule = {
  'no-restricted-imports': [
    'error',
    {
      paths: [...EXEC_MOAT_IMPORT_PATHS, ...AI_SDK_IMPORT_PATHS],
      patterns: [...EXEC_MOAT_IMPORT_PATTERNS, ...AI_SDK_IMPORT_PATTERNS],
    },
  ],
};

// The test toolkit's own tests render small React and Ink fixtures through ink-testing-library. Only
// the two roots `react` and `ink` are re-permitted there: react-dom, every React and Ink subpath and the
// Ink renderer binding stay walled, with the exec moat and the model SDK. The package's source gets no
// re-permit at all.
const TEST_KIT_REACT_INK_ROOTS = new Set(['react', 'ink']);
const testKitTestImportRule = {
  'no-restricted-imports': [
    'error',
    {
      paths: [
        ...EXEC_MOAT_IMPORT_PATHS,
        ...AI_SDK_IMPORT_PATHS,
        ...REACT_INK_IMPORT_PATHS.filter((entry) => !TEST_KIT_REACT_INK_ROOTS.has(entry.name)),
      ],
      patterns: [
        ...EXEC_MOAT_IMPORT_PATTERNS,
        ...AI_SDK_IMPORT_PATTERNS,
        ...REACT_INK_IMPORT_PATTERNS,
      ],
    },
  ],
};

// Local-only ignores (untracked working-copy trees). This checkout can double as a
// multi-project workspace, so `eslint .` would otherwise walk many non-repo trees
// (ESLint 9 does not read .gitignore). Loaded best-effort — a clean clone has neither
// the file nor those directories, so its absence is fine.
let localIgnores = [];
try {
  ({ default: localIgnores } = await import('./eslint.ignores.local.mjs'));
} catch {
  localIgnores = [];
}

// Floor on the local-only ignores loaded above: this config and eslint.ignores.local.mjs are
// both untracked, so an entry there could silently disable linting on a real repo tree — the
// vacuous-gate failure the policy fixtures exist to prevent, one level up. Reject any local
// ignore that targets a tracked tree; the repo's own intentional ignores live in the config's
// ignores block below, not here.
// Match a repo tree as a path SEGMENT anywhere in the glob, not just at the start — so a
// non-anchored form (`**/packages/**`) or an absolute path (`/home/.../packages/**`) that would
// still ignore tracked files is flagged, not only the bare `packages/**` form.
const REPO_TREES = /(^|\/)(packages|apps|test|scripts|config)(\/|$)/;
// Positive control (lint-test-policy.mjs idiom): prove the floor can fire on BOTH the anchored
// and the embedded-segment forms, else a broken pattern would let a real overreach pass green.
if (!REPO_TREES.test('packages/**') || !REPO_TREES.test('**/packages/**')) {
  throw new Error('eslint.ignores.local repo-tree floor is vacuous');
}
const overreach = localIgnores.filter((p) => typeof p !== 'string' || REPO_TREES.test(p));
if (overreach.length) {
  throw new Error(`eslint.ignores.local.mjs may not ignore a repo tree: ${overreach.join(', ')}`);
}

// Resolves '@minitui/*' through the root solution tsconfig, for the DAG rule in both the TypeScript and
// the JavaScript block.
const importResolverSettings = {
  'import/resolver': { typescript: { project: ['./tsconfig.json'] } },
};

export default tseslint.config(
  {
    // The planted-violation fixture is INTENTIONALLY a permanent boundary violation.
    // Exclude it from the repo-wide lint so `turbo run lint` / `pnpm lint` stay green
    // on a clean tree; it is exercised on demand via `lint:boundary-fixture`.
    ignores: [
      '**/dist/**',
      '**/dist-types/**',
      '**/node_modules/**',
      '**/*.tsbuildinfo',
      // Hand-written ambient declarations (e.g. the runtime-leaf predicate types) are
      // not part of any tsc project, so the type-aware project service can't lint them.
      '**/*.d.mts',
      '**/*.d.cts',
      'test/eslint-boundary-fixture/**',
      'apps/eslint-policy-fixture/**',
      // Compiled only by scripts/check-type-fixtures.mjs, where each must fail on its marked line.
      'packages/agent-core/type-fixtures/**',
      // Hostile programs, read as text by the closed engine's tests and never imported.
      'packages/exec/test/fixtures/engine/**',
      // Any local-only working-copy trees (absent in a clean clone) come from the
      // best-effort loader above; the rule set is untouched.
      ...localIgnores,
    ],
  },
  js.configs.recommended,
  // recommendedTypeChecked (not plain recommended) is the TYPE/ASYNC half of the clean-code
  // gate: it turns on no-explicit-any + the no-unsafe-* family + the type-aware
  // no-floating-promises at error level — the enforcement AGENTS.md's "no `as any` masking a
  // real type gap" previously left to review. (The lint:test-policy mock-grep is the
  // other half — replacement-mock bans; this is the type/async half.)
  ...tseslint.configs.recommendedTypeChecked,
  {
    // Shipped source only: no console output (diagnostics go through the injected DiagnosticsPort) and
    // no file longer than 800 lines. Tests and scripts are outside this block on purpose. Witness rows in
    // config/eslint-witness-rows.js prove both rules fire on a source path and stay quiet on a test path.
    files: ['packages/*/src/**/*.{ts,tsx,mts,cts}', 'apps/*/src/**/*.{ts,tsx,mts,cts}'],
    rules: {
      'no-console': 'error',
      'max-lines': ['error', { max: 800 }],
    },
  },
  {
    // JavaScript files take the same plugins and the DAG rule: without them the policy rules named below
    // are unknown to a .js/.mjs file (and a forbidden edge would pass in one). They carry no type
    // information, so none of the type-aware rules are enabled here.
    files: ['**/*.{js,jsx,mjs,cjs}'],
    plugins: { import: importPlugin, minitui: policyPlugin },
    settings: importResolverSettings,
    rules: {
      'import/no-restricted-paths': restrictedPathsRule(BOUNDARY_ZONES),
    },
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
    plugins: { import: importPlugin, minitui: policyPlugin },
    languageOptions: {
      parserOptions: {
        // Type-aware rules need the TS program. projectService (not `project`) is the
        // typescript-eslint 8 choice for a composite/solution monorepo — it locates each
        // package's own tsconfig via the language service (the root solution tsconfig is
        // `include: []`, so `project: ['./tsconfig.json']` would type-check nothing). The two
        // root config .ts files that sit outside every package tsconfig are excluded below.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: importResolverSettings,
    rules: {
      // THE acyclic-DAG gate. Error-level, hard CI gate. Zones in config/eslint-boundaries.js.
      'import/no-restricted-paths': restrictedPathsRule(BOUNDARY_ZONES),
      // The type/async gate, reaffirmed at error over the preset so the guarantee stays
      // legible and survives a preset swap: no dangling promises, no `any` escape hatch.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      // A suppression comment hides a type gap from the compiler: a description does not make it allowed.
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': true,
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-check': false,
        },
      ],
      // A triple-slash types/path/lib reference hands a package a type dependency that no import wall
      // sees (a React type in a renderer-agnostic package, the vitest globals in a test).
      '@typescript-eslint/triple-slash-reference': [
        'error',
        { types: 'never', path: 'never', lib: 'never' },
      ],
      // Cyclomatic-complexity ceiling — catches tangled functions by branch count, the
      // companion to the 800-line file ceiling. 15, not the more
      // common 10, stays a real gate for the ~200 ordinary functions. POLICY: the ceiling
      // is NEVER raised — raising it
      // would silently permit unbounded complexity everywhere. The genuinely irreducible
      // cases — an event-dispatch or stream-loop `switch` over a CLOSED union, which is
      // exhaustive rather than tangled — opt out ONE AT A TIME with a targeted
      // `// eslint-disable-next-line complexity` at their own definition (the same honest
      // named-exception mechanism used below for require-yield / require-await). The exact
      // SET of functions that breach 15 is NOT hand-enumerated here: early hand-counts
      // spread 15/16/18/23/30/34 for the same function, so only the real eslint settles
      // membership at build — each over-ceiling function then earns its own disable (an
      // irreducible closed-union dispatcher) or a helper extraction
      // (a decomposable one). Do not hand-count; do not raise the ceiling.
      complexity: ['error', 15],
      // Casing as a CI rule: PascalCase types, camelCase functions, UPPER_CASE / PascalCase
      // (React components) variables. Conservative — object properties, imports, and
      // parameters stay unrestricted so external-API field names don't false-positive.
      // React components declared as function STATEMENTS (`function GenerationStatus()`,
      // `function OffCatalogFallback()`) are PascalCase functions — a PascalCase-name FILTER
      // re-permits them without widening the camelCase rule for ordinary functions.
      '@typescript-eslint/naming-convention': [
        'error',
        { selector: 'typeLike', format: ['PascalCase'] },
        { selector: 'function', format: ['camelCase'] },
        {
          // component exception: a function whose name starts uppercase is a React
          // component — the filter narrows this entry to those names, so an ordinary function
          // still falls to the camelCase entry above and only PascalCase-named ones are exempt.
          selector: 'function',
          filter: { regex: '^[A-Z]', match: true },
          format: ['PascalCase'],
        },
        {
          selector: 'variable',
          format: ['camelCase', 'UPPER_CASE', 'PascalCase'],
          leadingUnderscore: 'allow',
        },
      ],
      // Permits the immutability mandate's rest-sibling discard idiom (`const { [head]:
      // _drop, ...keep } = doc`) — the ban-on-mutation style forces destructure-drop
      // instead of `delete`, so the discarded binding needs a leading-underscore escape.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { ignoreRestSiblings: true, varsIgnorePattern: '^_', argsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // The exec capability wall covers every shipped package, app, and test file (not just
    // src/): the zero-replacement-mock policy pushes test authors toward real
    // implementations, so a subprocess call is exactly as likely to appear in a test as in
    // src. The exec package itself (the one package allowed this capability) and
    // package-local tooling scripts stay out of scope. The boundary-fixture directory is
    // also excluded here because it plants deliberate violations of OTHER rules (e.g. the
    // vitest-replacement-api evasion fixtures use the same indirect-loader shapes this wall
    // watches for) that would otherwise pick up a second, unwanted violation from this wall
    // once it covers test/** broadly; those specific fixtures are listed in the next block
    // instead, where only this wall's own rules apply.
    //
    // Which arm each lint:policy-fixtures witness proves:
    //   apps/**     — proven by apps/eslint-policy-fixture/src/* (drop this arm and the
    //                 fixture gate reds: those fixtures match no other arm).
    //   packages/** — the LIVE moat over real package src + tests. A mapped fixture proves
    //                 only the rule object, so this arm, each re-permit block below and
    //                 each package's DAG zone are proven by the witness rows in
    //                 scripts/check-eslint-policy-fixtures.mjs, which lint code against a
    //                 real file of every package: removing one turns that registry red.
    //   test/**     — the integration package's suites under the root test/ tree (the
    //                 boundary-fixture dir stays ignored), proven by the test/security witness
    //                 rows. The later test-file block carries only eval / globals /
    //                 vitest-replacement-api, so this arm is their only no-restricted-imports /
    //                 no-restricted-capability-load cover.
    files: [`packages/**/*.${SOURCE_EXT}`, `apps/**/*.${SOURCE_EXT}`, `test/**/*.${SOURCE_EXT}`],
    ignores: ['packages/*/scripts/**', 'scripts/**', 'test/eslint-boundary-fixture/**'],
    rules: execMoatCapabilityRules,
  },
  {
    // The boundary-fixture files that specifically exercise the exec capability wall above
    // (excluded from its glob so sibling fixtures for other rules can't collide with it).
    files: [
      'test/eslint-boundary-fixture/illegal-dynamic-capability.ts',
      'test/eslint-boundary-fixture/illegal-nonliteral-load.ts',
      'test/eslint-boundary-fixture/illegal-create-require-capability.ts',
      'test/eslint-boundary-fixture/illegal-get-builtin-module.ts',
      'test/eslint-boundary-fixture/illegal-module-export-capability.ts',
      'test/eslint-boundary-fixture/illegal-process-export-capability.ts',
      'test/eslint-boundary-fixture/illegal-computed-process-capability.ts',
      'test/eslint-boundary-fixture/illegal-eval-capability.ts',
      'test/eslint-boundary-fixture/illegal-implied-eval-capability.ts',
      'test/eslint-boundary-fixture/illegal-test-file-capability.test.ts',
      'test/eslint-boundary-fixture/illegal-ai-sdk-import.ts',
      'test/eslint-boundary-fixture/illegal-react-import.ts',
      'test/eslint-boundary-fixture/illegal-mjs-capability.mjs',
    ],
    rules: execMoatCapabilityRules,
  },
  {
    // @minitui/agent-core is the ONE package permitted the model SDK — re-permit `ai`/`@ai-sdk/*` here
    // (this block is AFTER the wide exec-moat block, so it wins) while keeping the exec-moat bans. The
    // other execMoatCapabilityRules keys (eval / globals) are separate rule ids that merge, so only
    // no-restricted-imports and the capability-load options are overridden. The SDK stays walled as a
    // dynamic value load (a lazy `import('ai')` would reach the SDK's MCP client past the static ban) and
    // is legal in type position only.
    files: [`packages/agent-core/**/*.${SOURCE_EXT}`],
    // The pack-consumer script spawns a package manager by design; scripts directories are wall-exempt.
    ignores: ['packages/*/scripts/**'],
    rules: {
      ...agentCoreImportRule,
      'minitui/no-restricted-capability-load': ['error', { allowTypeFamilies: ['model-sdk'] }],
    },
  },
  {
    // @minitui/renderer-ink + @minitui/cli are the ONLY packages permitted React/Ink (the swap
    // boundary) — re-permit react/ink/@json-render/ink here (AFTER the wide block, so it wins) while
    // keeping the exec-moat + SDK-wall bans. The capability-load option re-permits the same family for
    // dynamic and type-position loads.
    files: [`packages/renderer-ink/**/*.${SOURCE_EXT}`, `apps/cli/**/*.${SOURCE_EXT}`],
    ignores: ['packages/*/scripts/**'],
    rules: {
      ...rendererInkImportRule,
      'minitui/no-restricted-capability-load': ['error', { allowFamilies: ['react-ink'] }],
    },
  },
  {
    // The test toolkit's own tests: `react` and `ink` by exact name, never the whole react-ink family
    // (it also holds react-dom and the Ink renderer binding).
    files: [`packages/test-kit/test/**/*.${SOURCE_EXT}`],
    rules: {
      ...testKitTestImportRule,
      'minitui/no-restricted-capability-load': ['error', { allow: ['react', 'ink'] }],
    },
  },
  // (a) @minitui/exec is the ONE package permitted the exec-moat capabilities (child_process / the
  // OS sandbox runtime / the MCP client). AFTER the wide capability block (so it wins), DROP only the
  // exec-moat import bans while KEEPING the model SDK and React/Ink banned — exec is neither the agent
  // loop nor a renderer. no-eval / no-implied-eval / no-restricted-globals / capability-load come from
  // the wide block (exec is no longer in its ignores). Mirrors agentCoreImportRule / rendererInkImportRule.
  // The static-capability rule keeps the sandbox runtime and the MCP client out of exec's static value
  // imports: only the lazy load in sandbox/ and type-only imports reach the runtime, and the MCP client
  // is re-permitted for the mcp directories in the next block.
  {
    files: [
      `packages/exec/**/*.${SOURCE_EXT}`,
      'test/eslint-boundary-fixture/exec-walls/react-import.ts',
      'test/eslint-boundary-fixture/exec-walls/ai-sdk-import.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...AI_SDK_IMPORT_PATHS, ...REACT_INK_IMPORT_PATHS],
          patterns: [...AI_SDK_IMPORT_PATTERNS, ...REACT_INK_IMPORT_PATTERNS],
        },
      ],
      'minitui/no-static-capability-import': 'error',
    },
  },
  // The MCP client is a static import of the mcp directories (source and tests); the allow list names
  // its scope only, so the sandbox runtime stays walled there.
  {
    files: [
      `packages/exec/src/mcp/**/*.${SOURCE_EXT}`,
      `packages/exec/test/mcp/**/*.${SOURCE_EXT}`,
    ],
    rules: {
      'minitui/no-static-capability-import': ['error', { allow: ['@modelcontextprotocol'] }],
    },
  },
  // (b) intra-exec child_process wall: only the spawner directory (exec/), the sandbox directory (sandbox/)
  // and the barrel (index.ts) may reach the builtin; every other exec source file, present or future, may
  // NOT — dispatch/ routes through the sandbox-wrapped runner, mcp/ through the sandbox-wrapped stdio
  // transport. This REPLACES (a) for these files, so it
  // re-carries the SDK + React/Ink bans TOGETHER with the two child_process paths (a superset) — but
  // NOT the MCP/sandbox paths (mcp/ legitimately imports the MCP client). child_process is a NODE
  // BUILTIN, so the biting rule is no-restricted-imports (import/no-restricted-paths can never match a
  // bare builtin — a vacuous gate here). The no-restricted-syntax arm closes the dynamic forms.
  {
    files: [
      `packages/exec/src/**/*.${SOURCE_EXT}`,
      'test/eslint-boundary-fixture/exec-walls/mcp-spawn.ts',
      'test/eslint-boundary-fixture/exec-walls/mcp-dynimport.ts',
    ],
    ignores: [
      'packages/exec/src/exec/**',
      'packages/exec/src/sandbox/**',
      'packages/exec/src/index.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'child_process',
              message:
                'Only exec/ and sandbox/ may spawn; route through the sandbox-wrapped runner.',
            },
            {
              name: 'node:child_process',
              message:
                'Only exec/ and sandbox/ may spawn; route through the sandbox-wrapped runner.',
            },
            ...AI_SDK_IMPORT_PATHS,
            ...REACT_INK_IMPORT_PATHS,
          ],
          patterns: [...AI_SDK_IMPORT_PATTERNS, ...REACT_INK_IMPORT_PATTERNS],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.value=/^(node:)?child_process$/]',
          message:
            'Only exec/ and sandbox/ may spawn; dynamic import of child_process is walled — route through the sandbox-wrapped runner.',
        },
        {
          selector:
            "CallExpression[callee.name='require'] > Literal[value=/^(node:)?child_process$/]",
          message:
            'Only exec/ and sandbox/ may spawn; require of child_process is walled — route through the sandbox-wrapped runner.',
        },
      ],
    },
  },
  // (c) the sandbox dir is the ONE place inside exec permitted the OS-sandbox runtime's dynamic import
  // (the fail-closed loading seam). AFTER the wide capability block (so it wins), re-permit that EXACT
  // root specifier via the capability-load rule's additive `allow` option. This overrides ONLY the
  // capability-load rule id; flat config merges the other detectors (nonliteral / indirect-loader from
  // the wide block, eval / globals, block (a)'s import bans), so they all still bite here — the MCP
  // client and every deep runtime subpath stay capability-walled. Never dir-scope the rule `off`: that
  // would silence the nonliteral / indirect-loader detectors in the moat's own dir. The two fixture
  // paths keep the re-permit non-vacuous — the legal runtime import lints clean, the banned MCP sibling reds.
  {
    files: [
      `packages/exec/src/sandbox/**/*.${SOURCE_EXT}`,
      'test/eslint-boundary-fixture/exec-walls/sandbox-asrt-dynimport.ts',
      'test/eslint-boundary-fixture/exec-walls/sandbox-mcp-dynimport.ts',
    ],
    rules: {
      'minitui/no-restricted-capability-load': [
        'error',
        { allow: ['@anthropic-ai/sandbox-runtime'] },
      ],
    },
  },
  {
    files: [
      `packages/sanitizer/src/**/*.${SOURCE_EXT}`,
      'test/eslint-boundary-fixture/illegal-sanitizer-import.ts',
    ],
    rules: {
      'minitui/sanitizer-local-imports-only': 'error',
    },
  },
  {
    // Outside the test globs (source, package-root files, vitest configs, the root setup file, scripts)
    // only the vitest import arm applies, under its own rule id so the test block below keeps the full
    // rule and is not inheriting a narrower option set.
    files: [`**/*.${SOURCE_EXT}`],
    ignores: [...TEST_FILE_GLOBS, ...TEST_KIT_SRC_GLOBS, ...EVAL_SRC_GLOBS],
    rules: { 'minitui/no-vitest-replacement-import': 'error' },
  },
  {
    files: [...TEST_FILE_GLOBS, ...TEST_KIT_SRC_GLOBS, ...EVAL_SRC_GLOBS],
    rules: {
      'minitui/no-vitest-replacement-api': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-restricted-globals': noDynamicFunctionGlobal,
    },
  },
  {
    // Files no tsconfig program includes: JavaScript, the tool and vitest configs, the root determinism
    // test, the scripts tests, the boundary fixtures and the virtual witness paths. They are linted
    // without type information. Package and app test files are in their package's tsconfig.test.json
    // and get the typed lane below.
    files: [
      '**/*.js',
      '**/*.jsx',
      '**/*.mjs',
      '**/*.cjs',
      'vitest.config.ts',
      'vitest.shared.ts',
      'vitest.determinism.constants.ts',
      'vitest.determinism.setup.ts',
      'vitest.determinism.test.ts',
      '**/tsup.config.ts',
      '**/vitest.config.ts',
      ...TEST_FILE_GLOBS,
    ],
    ignores: [
      'packages/*/test/**/*.{ts,tsx}',
      'apps/*/test/**/*.{ts,tsx}',
      'test/{e2e,security,conformance}/**/*.{ts,tsx}',
    ],
    ...tseslint.configs.disableTypeChecked,
  },
  // The virtual witness paths name no file: they stay on the syntactic lane wherever they sit.
  { files: ['**/__witness__.test.{ts,tsx}'], ...tseslint.configs.disableTypeChecked },
  {
    // Package and app tests are type-checked through their package's tsconfig.test.json (every package
    // has one); the integration suites under the root test/ tree through test/tsconfig.json. Five rule families are off for tests by name: see the reason beside each.
    files: [
      'packages/*/test/**/*.{ts,tsx}',
      'apps/*/test/**/*.{ts,tsx}',
      'test/{e2e,security,conformance}/**/*.{ts,tsx}',
    ],
    ignores: ['**/__witness__.test.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: [
          './packages/*/tsconfig.test.json',
          './apps/*/tsconfig.test.json',
          './test/tsconfig.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // a real implementation of a Promise-returning port is async without an await
      '@typescript-eslint/require-await': 'off',
      // hostile input enters tests through JSON.parse into a typed variable
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      // type-level assertion aliases start with an underscore
      '@typescript-eslint/naming-convention': 'off',
      // tests reject and throw non-Error values on purpose
      '@typescript-eslint/prefer-promise-reject-errors': 'off',
      '@typescript-eslint/only-throw-error': 'off',
      // async listeners and deliberately rejecting sinks are what these tests hand to void callbacks
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
    },
  },
  {
    // A disable directive in the test toolkit's source or the eval harness is a counted, reasoned
    // exception: a stale one is an error, as on the typed test lane.
    files: [...TEST_KIT_SRC_GLOBS, ...EVAL_SRC_GLOBS],
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    // A cast to never or through unknown hides a type gap. Allowed only at the rows counted in
    // CAST_DIRECTIVE_ALLOWLIST (config/eslint-policy.js), each with a reasoned disable directive.
    // The exec-wall fixtures and the exec source tree keep the selectors of the exec wall, which this
    // block would replace.
    files: [...TEST_FILE_GLOBS, ...TEST_KIT_SRC_GLOBS, ...EVAL_SRC_GLOBS],
    ignores: ['test/eslint-boundary-fixture/exec-walls/**', 'packages/exec/src/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'TSAsExpression > TSNeverKeyword.typeAnnotation',
          message: 'A cast to never hides a type gap: build a real value of the type.',
        },
        {
          selector:
            'TSAsExpression[expression.type="TSAsExpression"][expression.typeAnnotation.type="TSUnknownKeyword"]',
          message: 'A cast through unknown hides a type gap: build a real value of the type.',
        },
      ],
    },
  },
);

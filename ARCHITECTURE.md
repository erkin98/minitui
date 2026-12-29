# Architecture

minitui is a terminal agent that builds small, single-purpose apps on demand. In the code that ships today the model
never emits code. It emits a declarative spec that can only name components and actions from a frozen catalog, and every
action with a side effect passes a permission gate and runs inside an OS sandbox. This file is the structure and the
rules that keep it that way. It describes structure and rules, not status.

The owner has decided where this goes: the model writes the whole small app as a program,
and the app runs only inside a closed JavaScript engine (WebAssembly) that can call three things, drawing, a question to
the host (the only way to read the folder the person picked) and the clock, and nothing else: no files, no network, no
other programs. The catalog, the spec and the runtime host then retire. Four parts of it are built and used by no
screen yet: the closed engine, in `exec`, the writer that asks the model for a program, in `agent-core`, the store
that keeps the apps, in `apps/cli`, and the folder door, in `exec` and `apps/cli`. The rest of this is marked "decided, not built" below. Every other rule describes the code as it is.

Each rule below says what enforces it: a gate (a file that fails the build) or "convention" (people and reviewers). A
convention that gets broken twice is a candidate for a gate.

## Packages

Thirteen `@minitui/*` packages and one private app. Twelve packages and the app exist today.

<!-- prettier-ignore -->
|Package|Job|May import|
|-|-|-|
|`types`|Shared contracts and value schemas|nothing internal|
|`sanitizer`|The one place terminal escape sequences are stripped|nothing internal|
|`transport`|Message bus, state store, snapshot deltas|types, sanitizer|
|`renderer-core`|The renderer port and the action-dispatch contracts|types|
|`catalog`|The frozen allowlist of components and actions; spec validation (to retire once apps run in the closed engine)|types, renderer-core, sanitizer|
|`spec`|The declarative spec format, streaming compile, semantic checks (to retire once apps run in the closed engine)|types, catalog|
|`agent-core`|The model loop and the writer, one call that asks the model for a whole app (`createWriter`); the only package that talks to the model SDK|types, transport, spec, sanitizer|
|`exec`|Shell parsing, the permission engine, the OS sandbox, the local runner, the action router and the closed engine for model-written apps (`startApp`)|types, renderer-core, sanitizer|
|`renderer-ink`|The Ink implementation of the renderer port|types, renderer-core, catalog, sanitizer|
|`runtime-host`|Mounts a validated spec over the one shared store, routes the actions a renderer raises, relaunch re-bind of typed parameters (to retire once apps run in the closed engine)|types, transport, spec, renderer-core|
|`test-kit` (private)|The shared test toolkit: a scripted model provider, a permission engine double, a tool registry, a headless host over the real Ink mount, golden helpers and the canonical merge fixtures. Never in a product bundle|types, spec, renderer-core, renderer-ink; its own tests also the catalog, `react` and `ink`|
|`apps/cli` (private app)|The `minitui` bin and the composition root: the one place that names concrete implementations and wires them into a host; boot detection, terminal restore and the log file; its eval harness under `eval/`, which `src` and `bin` may not import, `src/model-route.ts`, the route and the cleaner the entry and the harness share, `src/spend-store.ts`, the file that counts what the writer spent, `src/apps/`, the kept apps and their versions, and `src/folder/`, the door to a folder the person picks|every runtime package, not test-kit or integration-tests|
|`integration-tests` (private, root `test/`)|The suites only a package that imports everything can run: the merge spine and the production composition end to end, the five cross-package security files, the render-local parity of the host and the renderer, and the pre-push gate list. Every suite runs in every test run; only the live sandbox row needs `RUN_E2E`|every package; no DAG zone. No package and not the app may import its suites or their support code|

Not built yet: `library` (types, spec).

The table follows `config/eslint-boundaries.js`. If they disagree, the config wins and this table is wrong.

## The three seams

1. **Renderer swap boundary.** `renderer-core` is the port, `renderer-ink` the implementation. Only `renderer-ink` and
   `cli` may import `ink`, `react` or `@json-render/ink`, so the terminal UI can be replaced without touching the rest.
   The one exception is test-kit's own tests, which may import `react` and `ink` by exact name to drive small Ink
   fixtures; its source may not. Enforced: `eslint.config.js` (restricted imports).
2. **No-code catalog seam (today).** The agent can only produce specs whose every element and action is in the
   catalog. Nothing it writes is executed as code. Enforced: spec and catalog validation and their tests.
   **Closed-engine seam (built, not used by the product yet).** A model-written app runs only through `exec`'s
   `startApp`, inside the closed engine, and can call only drawing, the host's folder question and the clock. Enforced:
   `packages/exec/test/security/closed-engine.security.test.ts` and `engine-limits.security.test.ts`; the module's
   imports and hashes in `packages/exec/test/exec/engine/engine-files.test.ts`.
3. **Exec moat.** Every command passes the host's own parse, the deny-first permission engine and the sandbox. Only
   `exec` may import `child_process`, the sandbox runtime or the MCP client; only `agent-core` may import the model
   SDK. Enforced: `eslint.config.js` (capability walls).

## One implementation, many callers

<!-- prettier-ignore -->
|Concern|Home|The rule|
|-|-|-|
|Stripping terminal escapes|`packages/sanitizer`|One strip path. No second one, no parser dependency. Enforced: it imports nothing internal.|
|Parsing a shell command|`packages/exec/src/permission/shell`|The host parses; the agent never does. Anything not modelled is denied. Convention, with security tests.|
|The hard floor|`packages/exec/src/permission/hard-floor.ts`|Secret reads, destructive removes of home or root, and network egress are refused even in the most permissive mode. Convention, with security tests.|
|Secret paths|`packages/exec/src/permission/secret-paths.ts`|One list, shared by the floor, the saved grants, the sandbox and the folder an app is given. Convention.|
|The sandboxed child's environment|`hardenChildEnv` in `packages/exec/src/sandbox/manager.ts`|An allowlist. Every spawn takes its environment from it. The closed engine's child starts with an empty one. Convention, with tests.|
|Sandbox write and egress policy|`packages/exec/src/sandbox/config.ts`|Refuse a bad policy; never relax one. Convention, with tests.|
|Running a local process|`packages/exec/src/exec/local-runner.ts`|The one wrap site: every spawn of a command is sandbox-wrapped, runs in its own process group, takes its environment from the wrap and reports its end back to the sandbox. The runner refuses a command that is not an absolute path, spawns the checked command as given, and bounds its event queue by pausing the child's output while the reader is behind. The one other spawn is the capability provider's probe (`packages/exec/src/exec/capabilities.ts`): the host-resolved ffmpeg with fixed list flags, unwrapped by design. The same provider's `statFile` answers missing for a path the hard floor protects; that and the folder an app is given are the two imports from `src/exec/` into `src/permission/`. The third spawn is the closed engine's (next row). Convention, with tests.|
|Running a model-written app|`packages/exec/src/exec/engine/session.ts`|The only owner of the app's process, timer and working folder. The start is not a gated command, and in the first version it runs without the OS sandbox: the WebAssembly module is the wall, Node's permission flags the second one. The child gets its program as text, an empty environment and one message at a time; it ends itself when one call takes 5 s, so a stuck app does not outlive minitui. What the child may say is decided in `turns.ts` and `wire.ts`, which touch no process; frames leave as text, line breaks and colours only. Convention, with security tests.|
|Which folder an app is given|`openFolder` in `packages/exec/src/exec/engine/folder.ts`, with `packages/exec/src/permission/folder-places.ts`|The refusal sits where the folder is resolved and listed, so every start of an app goes through it, in every mode: `/`, the home folder itself (the one of `HOME` and the one the system keeps for the account) and the folders that hold homes, `/proc`, `~/.config` and the folder `XDG_CONFIG_HOME` names, the secret places and minitui's own data folder are refused, by the path as given and as it is behind its links. Files with a name of the secret list are left out and counted, and an app can ask for a file only by its number in the list. It knows a secret by its name or place, never by what is in it. Convention, with security tests.|
|The engine's files|`packages/exec/engine/`|The vendored quickjs-ng source, `glue.c`, the built `engine.wasm` and the child's program, with their hashes in `checksums.json`. A changed byte ends the build. `build.sh --check` rebuilds the module and compares it; it needs zig 0.17.1 and is run by hand. Enforced: `packages/exec/scripts/bundle-engine.mjs`.|
|Running an action|`packages/exec/src/dispatch/router.ts`|The only public way to run an action: the sandbox guard, then the real path of the merge output's directory and the check that nothing is at the output name yet, then the permission engine, then the handler. The per-kind handlers stay internal. Enforced for the public names: `packages/exec/test/surface.test.ts`.|
|Reading the merge slots|`readMergeSlots` in `packages/exec/src/permission/resolve-request.ts`|One reader of the merge parameters, used for the consent text and for the run, so the two cannot describe different commands. Convention, with tests.|
|Text of a fault|`boundFaultText` in `packages/exec/src/dispatch/exec-local-handler.ts`|Every fault text exec builds is stripped of escapes and windowed here. Convention, with tests.|
|The output file of a merge|`packages/exec/src/dispatch/output-file.ts`|The host makes the empty output exclusively and holds it open for the run; one finisher closes it and, for a run that did not settle, removes it if the path still names the same file when the finisher checks. Convention, with tests.|
|The real path of the merge output|`packages/exec/src/dispatch/resolve-output.ts`|The router takes the real path of the output's directory before the permission gate, after the spelling it was given has passed the path rules and the hard floor, so the consent text, the engine's floor, the host-side create and the command name one path, and a refusal of the typed spelling stands. A directory that cannot be resolved is refused before the prompt. When the real path differs from the typed one it is floored too, before anything is learnt about the name, and an entry already at the output name (a file, a directory, a link) is refused before the prompt; the handler's exclusive create stays the control for a file that appears later. Operator rules and saved exact grants are matched against the real path, and an argument-shape ask is judged on the path ffmpeg receives. Convention, with tests.|
|The consent values of a gated action|`packages/runtime-host/src/dispatcher.ts`|The host router takes the kind and the permission descriptor of an action from the catalog, not from the renderer's context, refuses a context that disagrees, and reads the value of every root named by either template of the descriptor from the live state, so the consent box shows host values. A root with no live value is refused. Convention, with tests. The host itself leaves a key that no template names (the local merge's `mode`) as the renderer sent it; the parameter check it is given, catalog's `hostCatalogDeps` (`packages/catalog/src/host-deps.ts`, used by the cli and by the integration package), refuses any key outside the action's schema, so such a key is refused for every renderer.|
|The render-local actions|`packages/runtime-host/src/dispatcher.ts` (`RENDER_LOCAL_ACTIONS`); the renderer-ink binder holds its own list (`RENDER_LOCAL_ALLOWLIST`)|`setState`, `pushState` and `removeState` only, with json-render's parameter shapes. The host cannot import renderer-ink, so `test/conformance/render-local-parity.test.ts` checks the two lists across the packages: they are equal, each name writes state through the host, and the host refuses `log` and `exit` even when told they are local. Enforced by that test.|
|Restoring the terminal and the log file|`apps/cli/src/boot.ts`|One way out for the exit event, a terminating signal, a crash and the normal end: the run is stopped and leaves the screen, the terminal is given back, and running actions get 2.5 seconds to end, so that a half-written file is removed. Then a signal is sent again, with every other listener of it gone, and a crash ends with 1. The text of a crash reaches stderr only through an injected sanitising formatter. The log file is created with 0600 permissions, any filesystem error gives a writer that does nothing, and the diagnostics sink scrubs every finished line. Convention, with tests.|
|The consent answer|`apps/cli/src/consent.ts`|The overlay shows one request at a time, the oldest the engine surfaced, and every reply names that request's id, so an answer can never approve a later request; the rejection feedback is written by the host, never by the agent. Convention, with tests.|
|The consent answer in tests|`packages/test-kit/src/tools/test-consent-controller.ts`|The twin of the cli's consent controller for tests, which cannot import the cli: the same order (the oldest request first) and the same replies by request id. A change to one is made to the other. Convention, with tests.|
|The renderer's view of the store in tests|`test/e2e/support/ink-under-host.ts` (`rendererStore`)|The twin of the cli's `createRendererStoreIo` (`apps/cli/src/store-bridge.ts`) for the integration package, which cannot import the app: the snapshot stays the same object until the store changes, and every write goes through the store's own snapshot apply. A change to one is made to the other. Convention, with tests.|
|The model on the SDK loop|`ModelRoute` in `packages/agent-core/src/provider/provider-port.ts`|An SDK-loop provider comes with a model object, never a model id: on the SDK a string goes to its global provider, which defaults to a hosted gateway. A string there is a compile error. Enforced: `scripts/check-type-fixtures.mjs` (in `pnpm run lint`) compiles a fixture that passes one and must fail on exactly that line.|
|Reading the model stream|`readStreamPart` in `packages/agent-core/src/provider/stream-part.ts`|One reader per stream part type for both loops, and a list of the types deliberately not read. A part type a new SDK version adds is a compile error until it is placed in one of the two. Enforced: the same fixture check, with a fixture that takes one read type away.|
|The model API's endpoint|`anthropicProvider` in `packages/agent-core/src/provider/ai-sdk-provider.ts`|The provider package is built in this one place, for the provider and the model handle alike, with the endpoint fixed at `https://api.anthropic.com/v1`, so an `ANTHROPIC_BASE_URL` set for another tool cannot send the prompts or the key elsewhere. Convention, with a test that sets the variable.|
|Asking the model for an app|`createWriter` in `packages/agent-core/src/writer/writer.ts`|One call to the model for each use, through the provider port. The most it can cost is held in the spend store before it is sent and corrected after it; a call that could pass the cap is not sent. It is free only when the server turned it away with a reason that could be read; when the cost is not known, the most it can have cost stands. After a lost connection or a busy server the SDK can send a call again, up to twice; such a lost try is not counted on its own. Built, not used by the product yet. Convention, with tests.|
|What the model may learn of the person's files|`packages/agent-core/src/writer/request.ts` and `file-lines.ts`|A folder is told by closed lists of kinds and months, so a name cannot travel in their place. The text of a file goes out only as `FileLines`, at most twelve lines of one file for each yes, which only `FileLines.from` can make: the text that is shown to the person is the text that is sent, secrets hidden and unseen characters written out. Enforced: `scripts/check-type-fixtures.mjs`, with fixtures that make lines by hand and pass a file name as a kind.|
|What the person and the model are told of a picked folder|`openDoor` in `apps/cli/src/folder/door.ts`; the words stand in `words.ts` beside it|The one way from a path to a folder, for one that was typed and for one kept with an app. The names of the files are for the person alone. The model gets the shape, and the first lines of a file only after a yes; what the end of the read cut off (the last line, or the last word when no other line has text) is left out, because half a key has no form a pattern knows. `makeFolder` in `made-up.ts` makes a folder of the same shape with nothing of the person's in it, to try an app on. Built, not used by the product yet. Convention, with a test that reads every request for a planted name.|
|Hiding secrets in text for the model|`packages/agent-core/src/visibility/redaction.ts`|The first search stays as it is, and what the later ones find is hidden besides, so nothing the first one hides can show. The one exception is a text that holds at least 31 of the 32 code points from U+FDD0 to U+FDEF, which are never characters: up to four characters in front of a key in an address can show there, and never the key. Patterns in one list work on what the one before left, so a new pattern that could take a name from another gets a search of its own. Enforced: `packages/agent-core/test/redaction-never-shows-more.test.ts` compares made-up texts with a frozen copy of the first search.|
|What the model calls cost|`createSpendStore` in `apps/cli/src/spend-store.ts`|One file over all runs, only ever added to, so two windows cannot overwrite each other. A line that was cut off is left out with a warning; any other line that is not a record stops the calls and names the file. Built, not used by the product yet. Convention, with tests.|
|Keeping the apps the model wrote|`createAppStore` in `apps/cli/src/apps/store.ts`; what a version is stands in `version.ts` beside it|A folder for each app and two files for each version, the code and its facts. A file is whole or absent and never written again, and a version exists once its facts do, so a save that is cut off leaves no half version and two windows cannot overwrite each other. A change is refused when the app on the disk is not the one that was opened. The person's own API key is taken out of what is stored; every other text is stored as it was typed and is cleaned before it is drawn. Built, not used by the product yet. Convention, with tests.|
|Configuration layers|`apps/cli/src/config.ts`|Layers merge by a fixed precedence. The keys that redirect credentials, execution or telemetry are stripped from any layer that is not trusted, whatever their spelling or the layer's rank. Convention, with tests.|
|Secrets in what the program writes|`apps/cli/src/model-route.ts`, used by the entry (`apps/cli/src/index.ts`) and the eval harness|The API key reaches only the provider. Every finished log line, every crash line and every message to the person goes through one cleaner that removes the key and the terminal control characters, and the redaction policy handed to the session and the provider carries a pattern for the key, so it is removed from text on its way to the model too, the person's own words included. Convention, with tests.|

## Rules

1. **Imports follow the table, with no cycles.** Enforced: `import/no-restricted-paths` in `eslint.config.js` and
   `config/eslint-boundaries.js`; the composite `tsc -b` build is a second cycle detector.
2. **A package is used only through its barrel.** Each `package.json` exports `.` and nothing else, so a deep import
   does not resolve. Enforced: the `exports` field of each package.
3. **Fail closed.** An unsupported OS, a missing sandbox runtime or an unparsed command ends in a refusal. A gated
   command is never run unsandboxed. Convention, with a security suite. Decided, not built: the sandbox becomes
   optional in two modes chosen at start. In normal mode this rule stays (without a sandbox an app only looks); in
   bypass mode everything is allowed. The fixed refusal list (secret reads, removing the home folder or a disk, network
   fetches) stays on in every mode. The closed engine's start is not a gated command.
4. **Consent shows host-resolved values**, never text the agent wrote. Convention, with a security suite.
5. **Concrete implementations are named in one place**, the composition root in `apps/cli`. Packages depend on ports.
   Convention.
6. **Tests use real implementations.** A test double is a real implementation of the port, injected through the
   production seam. No `vi.mock`, no `vi.spyOn`, no `@ts-ignore`, no `as never` and no cast through `unknown`. Enforced:
   the test-file rules in `eslint.config.js` and `config/eslint-policy.js`, which also cover test-kit's source (the
   doubles other packages' tests import), counted by `scripts/lint-test-policy.mjs`.
   Any other cast that hides a type gap is caught in review.
7. **A gate must be able to fail.** Each lint rule that guards a boundary has a planted violation that must be
   reported. Enforced: `scripts/check-eslint-policy-fixtures.mjs`.
8. **Committed files explain the code in plain words.** They carry no references to working documents and no
   tracking ids. Enforced: `scripts/check-outbound-trace.mjs`. Tool and model names stay out by convention, with a
   manual check before each commit.
9. **Function complexity is at most 15.** Enforced: the `complexity` rule in `eslint.config.js`.
10. **Files stay small:** 200 to 400 lines typical, 800 at most, one responsibility each. Convention. No gate yet.
11. **Shared dependencies have one version.** Versions are declared once in the workspace catalog and packages
    reference `catalog:`. Enforced for the shared set (react, ink, zod, typescript, the parser) and for internal
    packages (workspace protocol): `.syncpackrc.json`. The catalog habit itself is convention.
12. **Tests are deterministic.** The clock, timezone, locale and terminal-size variables are frozen for every test.
    Enforced: `vitest.determinism.setup.ts`.
13. **Coverage floor:** 85% statements and lines, 80% branches and functions, in aggregate. Enforced:
    `vitest.shared.ts`. The coverage step leaves out each package's `test/surface.test.ts`: those tests build
    a TypeScript program and import nothing from `src` at run time. `apps/cli` is outside the coverage `include` (packages
    only); its tests run in the test and coverage steps. Convention.
14. **Adopt, do not rebuild.** Use the adopted libraries for what they do; build only the permission and sandbox core.
    Convention.
15. **Handle errors at boundaries** (user input, the model API, process execution, MCP, I/O), not around calls between
    trusted modules. Convention.
16. **A structural change updates this file in the same change.** A new package, a new import edge, a new seam or a new
    single implementation edits the tables above. Convention.

## What runs before code is accepted

The pre-commit hook runs its steps one after another and stops at the first failure: format, syncpack when a
manifest changes (the root one included), test policy, type check, then lint. The type check comes before lint because
it rebuilds the packages' declarations, which lint's typed rules read. The pre-push hook (`lefthook.yml`) runs ten
steps in order, cheapest first, and stops at the first failure: syncpack, format, policy fixtures, build, lint, type
check, composite type check, tests, coverage, and the pack check that installs each published tarball into a throwaway
consumer.

## One action, end to end

```mermaid
flowchart LR
    S[Spec element] --> R[renderer-ink]
    R --> D[Action dispatch]
    D --> G{Sandbox available?}
    G -->|no| X[Refuse]
    G -->|yes| P[Permission engine: hard floor first, deny by default]
    P -->|deny| X
    P -->|allow| E[Runner: sandbox-wrapped spawn]
    E --> N[Sanitizer]
    N --> V[Events to the state store]
```

The README's status table says which of these links exist today.

## A model-written app (in part built)

Built, and used by no screen yet: the writer, the closed engine and the store of kept versions. Decided, not built: the trial,
the folder you pick, the screen, and a change by typing.

```mermaid
flowchart LR
    Q[Problem line] --> W[Writer: the model writes the app]
    W --> T{Trial in the closed engine at five sizes}
    T -->|fails| W
    T -->|passes| K[Kept as a new version]
    K --> E[Closed engine: draw, ask, now]
    E -->|ask: read the picked folder| H[Host reads it]
    H --> E
    E --> N[Sanitizer]
    N --> V[Screen]
    V -->|a change, typed| W
```

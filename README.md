# minitui

[![CI](https://github.com/erkin98/minitui/actions/workflows/ci.yml/badge.svg)](https://github.com/erkin98/minitui/actions/workflows/ci.yml)
![status: pre-release](https://img.shields.io/badge/status-pre--release-orange)
![node >=22.13](https://img.shields.io/badge/node-%3E%3D22.13-339933)
![typescript strict](https://img.shields.io/badge/typescript-strict-3178c6)

A terminal agent that builds small apps on demand and runs them behind a permission gate and an OS sandbox.

You say what you want: _merge these two videos_, _join intro.mp4, talk.mp4 and outro.mp4 into day.mp4_. minitui does not paste a wall of shell at you, and today it does not run code a model wrote. It assembles a small interactive form from a fixed, trusted catalog of components, draws it in your terminal, and runs the commands behind it only after the host has parsed them, checked them against a deny-first permission engine, and wrapped them in a sandbox.

Where it is going: the model writes the whole small app as a program, and minitui runs it only inside a closed JavaScript engine that can draw, ask minitui to read the folder you picked, and read the clock, and nothing else. No files, no network, no other programs. The engine is built and tested, and so are the part that asks the model for the program, the one that keeps an app and its versions on your disk, and the check of the folder an app is given. The rest is not, and no screen uses any of them yet. The catalog below is what ships today.

> **Pre-release.** The packages and the `minitui` command are built and tested, and a full session has been run by hand on Linux. Intent routing, opening a kept app and apps beyond the video merge (renaming files by date, for one) are not built. Nothing is published, so the only way to run it is from source. See [Status](#status).

## Table of Contents

- [Security](#security)
- [Background](#background)
- [Install](#install)
- [Usage](#usage)
- [Architecture](#architecture)
- [Built with](#built-with)
- [Engineering practices](#engineering-practices)
- [Status](#status)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)

## Security

<!-- prettier-ignore -->
| Guarantee | Where it is enforced |
|-|-|
| Today the model cannot introduce code, only catalog elements and actions. | `catalog` allowlist, plus the structural and semantic checks in `spec`. |
| Built, not used by the product yet: a model-written app runs only inside a closed engine (WebAssembly) that can call drawing, a question to minitui (the only way to read the picked folder) and the clock. An app that uses too much time or output is ended, and its memory is capped. | `exec` closed engine, with a hostile app, a broken engine and 29 ways to use up time and memory as its tests. |
| Built, not used by the product yet: an app is not given your home folder itself, `~/.config`, `/proc` or a folder for keys, and in a folder it is given it does not see files that are known by name to hold secrets, such as `.env` or `id_rsa`. The names are a list: a secret in a file of another name is seen. | `exec`, where the folder is opened, so no start of an app goes around it. |
| The host, not the model, parses every shell command. Anything the parser does not model is denied. | `exec`: tree-sitter-bash with a positive allowlist of syntax node kinds. |
| Decisions are deny-first, and a hard floor cannot be overridden, even in the most permissive approval mode: network-fetch tools, `rm` of `$HOME` or `/`, and reads of secret files. | `exec` permission engine. |
| The consent box shows host-resolved values, never agent-written text, and a request that cannot be shown whole or holds invisible characters is denied. The text shown and the command spawned are read from the same resolved slots. | `exec` canonical-request check, `renderer-ink` overlay. |
| Built, not used by the product yet: a model that writes an app never learns the name of a file or folder, unless you type it or it stands in lines you showed. Of a folder it learns how many files of which kinds there are, their months and their size; of a file's text, at most twelve lines of one file each time you are asked, the same lines you would see and agree to first. Your own API key is taken out of everything that is sent. | The writer in `agent-core`, with tests that look for planted names and keys in the request. |
| Terminal output cannot drive your terminal. Escape and control sequences are stripped at a single chokepoint. | `sanitizer`, a zero-dependency leaf package. |
| Today the sandbox fails closed. The probe reports "unsupported" when the runtime is missing, fails to load, or the OS is Windows, and the handle then refuses to wrap a command and refuses every gated action kind. The action router asks the handle before each action. | `exec` sandbox handle, built on sandbox-runtime. |
| Decided, not built: the sandbox becomes optional in two modes chosen at start. In normal mode, without a sandbox an app only looks; in bypass mode, everything is allowed. The fixed refusal list stays on in every mode. | Nothing yet. |
| Local actions in a mini-app can only change app state. They cannot log, exit, or run commands. | A state-only allowlist in the renderer boundary. |
| Layering cannot silently erode. | Import-boundary lint at error level plus composite `tsc -b`, both in CI. |

### What it does not claim

- **A fault in V8.** The closed engine's wall is WebAssembly, and Node's permission flags are the second one. A program that broke out through a fault in V8 itself could end your other programs and, on Node 22 and 24, open a connection. The engine does not run inside the OS sandbox yet.
- **Interpreters and `find`.** The engine cannot model what `python -c` or `find -exec` will do. By default they need your approval. With `--yolo` they run without a question unless the floor refuses the text, and the promise rests on the sandbox.
- **The floor is a list, not a proof.** It names the common secret files, key types and network tools, and it reads the text of a command. What it does not catch is left to the sandbox, which keeps every program off the network, the ones the floor has no name for too, and denies reading a short list of folders and files in your home (`~/.ssh`, `~/.aws` and the like). A `.env` or a key file anywhere else is guarded by the floor alone: in a spelling the floor does not know, a command that you approve, or that `--yolo` lets through, can read it.
- **Platforms.** Linux and macOS are the targets. Windows is not supported: the sandbox handle refuses gated execution there before it loads the runtime. Ubuntu 26.04 is not supported yet: its AppArmor profile for bubblewrap (`bwrap-userns-restrict`) leaves the sandbox's inner stage without capabilities, so the sandbox cannot start and minitui refuses every gated action there. Linux sessions have been run by hand. On macOS 15 the test suites and the live sandbox suites passed in CI before the closed engine was added; what is newer has not run there yet, and no session has been run there by hand.
- **Hidden secrets are a list too.** Secrets are looked for in what tools give back, in error texts and in the lines of a file you show, by their known forms and by the names in front of them (`password: ...`). What you type goes to the model as you typed it, and so does an app's own code; only your own API key is taken out of both. A secret of another form, under another name, is not found. Some harmless text is hidden with them, such as a template value behind `password:`.
- **End to end.** Each guarantee above is tested at its own boundary, and the integration suites run the packages together with stand-ins for the model, the process spawn and the output file. A full session with a real model, the consent box and a merge under a live sandbox has been run by hand on Linux through the built `minitui` command. It has not been run on macOS, and no automated test calls a real model. Below that, the runner and router have merged two clips with audio under the sandbox on Linux, and refused a second merge to the same output, a write outside the merge policy, and a dispatch after an abort.

### Reporting a vulnerability

Please report it privately through the repository's **Security** tab (**Report a vulnerability**), not in a public issue. [SECURITY.md](SECURITY.md) says what is in scope and what to expect.

## Background

Two ways of letting a model touch your machine, and both are bad:

- **Generated shell** is opaque. Nobody reads a forty-flag `ffmpeg` line before pressing enter.
- **Generated code** is unbounded. A script the model wrote can do anything the model, or whoever prompted it, wants.

minitui takes a third route. In the code that ships today the model never emits code. It emits a _declarative spec_ that can only name components and actions from a frozen catalog. The model proposes, and the host decides: the host builds the command, parses it, shows you what it does with which files (never the model's description of it), and enforces the policy.

The route its owner has decided, of which the engine, the part that asks the model for a program, the one that keeps apps and the check of the folder are built, keeps the host in charge another way: the model writes the app, and the app runs only inside a closed engine that can draw, ask the host to read the picked folder, and read the clock. A program shut in that engine cannot reach files, the network or other programs, so what it can do is bounded by the engine, not by what the model wrote.

### What a run looks like

```mermaid
flowchart TD
    U([You]) -->|intent| G["Generate spec<br/>(model output, untrusted)"]
    G --> V

    subgraph host["Host code"]
        V[Validate] -->|ok| M[Mount in terminal]
        M -->|action fires| P[Parse the command]
        P --> D[Permission gate]
        D -->|ask| C[Consent box]
        D -->|allowed| S[Run in OS sandbox]
        C -->|yes| S
        S --> O[Sanitize output]
        O --> M
    end

    V -->|errors| G
    D -->|hard floor| X([Refused])
    C -->|no| X
```

The spec is the only thing the model produces, and it enters the host only through validation. Everything in the host box is minitui's own code. Steps 2 to 5 run today in the `minitui` command; routing and keeping are planned and not drawn (see [Status](#status)).

1. **Route** (planned). Your intent is classified as a quick answer, a one-shot command, or a generated mini-app.
2. **Generate (today).** For an app, the model streams a spec. Every element and action in it must exist in the catalog allowlist.
3. **Validate.** The spec is checked structurally and semantically (do the bindings resolve, is the named state real) with a repair-and-retry loop before anything is drawn.
4. **Render.** The validated spec mounts as an interactive terminal UI.
5. **Gate and run.** When an action fires, the host parses the command itself, splits compound commands, refuses opaque substitution, and resolves the result against the permission engine. Approved commands run inside an OS sandbox. Output has its terminal control sequences stripped before it reaches the screen.
6. **Keep** (planned). Apps worth keeping can be saved and relaunched, re-binding their parameters on the way back in.

### The consent box

When the engine cannot decide on its own, the host draws this in place of the app until you answer. It is the box for a merge of two clips, as the program draws it in a terminal of 64 columns:

```text
╔══════════════════════════════════════════════════════════════╗
║ Merge the selected videos into /home/ann/merged.mp4 using li ║
║ bx264                                                        ║
║                                                              ║
║ 'ffmpeg' '-i' '/home/ann/intro.mp4' '-i' '/home/ann/clip 2.m ║
║ p4' '-c:v' 'libx264' '/home/ann/merged.mp4'                  ║
║                                                              ║
║ · /home/ann/intro.mp4                                        ║
║ · /home/ann/clip 2.mp4                                       ║
║ · /home/ann/merged.mp4                                       ║
║                                                              ║
║ Allow? [a]lways / [y]es / [n]o (Esc denies)                  ║
╚══════════════════════════════════════════════════════════════╝
```

The box shows the program, the files, the codec and the output, never a sentence of the model's. The exact call has more in it: options that keep `ffmpeg` to local files of known formats, how the clips are joined, and at times a list file. minitui builds that call from the same values and adds the rest itself. Characters that could disguise the text (control characters, invisible and bidirectional formatting) are replaced with U+FFFD rather than drawn. If the request does not fit on the screen, it cannot be allowed, only denied. `always` is a narrow, session-only grant.

## Install

Nothing is published yet, so minitui runs from a clone. It has been run on Linux only.

```bash
git clone https://github.com/erkin98/minitui.git
cd minitui
pnpm install
pnpm build
```

### Dependencies

- Node 22.13 or newer, and pnpm 11 (the exact version is pinned in `package.json`).
- `ffmpeg`, for the video merge app.
- On Linux, the OS sandbox needs `bubblewrap`, `socat` and `ripgrep`. On Debian or Ubuntu:

  ```bash
  sudo apt-get install ffmpeg bubblewrap socat ripgrep
  ```

  On Ubuntu 24.04, bubblewrap also needs the AppArmor restriction on unprivileged user namespaces lifted, or an AppArmor profile for it; the [sandbox-runtime README](https://github.com/anthropic-experimental/sandbox-runtime) gives both. On Ubuntu 26.04 lifting the restriction is not enough: bubblewrap starts, but the sandbox's inner stage gets a user namespace without capabilities, and no working setup is documented yet, so 26.04 is not supported yet. The closest upstream report is [sandbox-runtime issue #428](https://github.com/anthropics/sandbox-runtime/issues/428), still open, where a failure on 26.04 is reported in the comments. If the sandbox cannot start, minitui refuses the gated action instead of running it unsandboxed.

- An Anthropic API key, read from `ANTHROPIC_API_KEY`.

Windows is refused by design. On macOS 15 the test suites and the live sandbox suites passed in CI before the closed engine was added; what is newer has not run there yet, and no session has been run there by hand.

## Usage

```bash
read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY   # paste the key; nothing is echoed
node apps/cli/bin/minitui.mjs merge intro.mp4 and clip2.mp4 into merged.mp4
```

minitui generates the app, draws it in your terminal, and asks before it runs anything. In the app, Tab moves the focus and Enter presses; `q` quits with exit code 0 and Esc cancels with 130. Each run calls the model and is billed to your key.

### CLI

```text
usage: minitui [options] <intent>

options:
  --yolo          approve allow/ask automatically (the hard floor still blocks)
  --accessible    render in screen-reader-friendly mode
  --model <id>    model id (default claude-sonnet-5-5; env MINITUI_MODEL)
  --effort <lvl>  reasoning effort, one of low, medium, high, xhigh, max (env MINITUI_EFFORT;
                  unset, the model's own default applies)
  --version       print version and exit
  --help          print this help and exit
```

A word that starts with a dash inside the intent goes after `--`, for example `minitui -- convert --fast.mp4`.

## Architecture

A pnpm and Turborepo monorepo. Dependencies point one way, and the build enforces it. The full structure and the rules that keep it are in [ARCHITECTURE.md](ARCHITECTURE.md).

<!-- prettier-ignore -->
| Package | Role | State |
|-|-|-|
| `@minitui/types` | Shared schemas and value types. | built |
| `@minitui/sanitizer` | The single strip for terminal control sequences. No dependencies. | built |
| `@minitui/transport` | The ports between the model loop and everything else, with a local adapter. | built |
| `@minitui/agent-core` | The model loop: streaming, retries, abort, loop guards, event stream. The writer, one call that asks the model for a whole app, is built and not used yet. | built |
| `@minitui/spec` | Streaming spec parse, structural and semantic validation, repair loop. | built; to retire once apps run in the closed engine |
| `@minitui/catalog` | The frozen component and action allowlist, and the prompt derived from it. | built; to retire once apps run in the closed engine |
| `@minitui/renderer-core` | The renderer port. No UI framework appears in its signature. | built |
| `@minitui/renderer-ink` | The Ink implementation of that port, including the consent overlay. | built |
| `@minitui/exec` | Shell parsing, permission engine, hard floor, grants store, sandbox handle (probe, wrap, policy checks, disposal), the local runner, the ffmpeg merge planner, the action router and the closed engine for model-written apps. The MCP client is planned. | partly built |
| `@minitui/runtime-host` | Mounts a validated spec over the shared store, routes the actions a renderer raises (the consent values are read from live state), and owns the session's lifetime. | built; to retire once apps run in the closed engine |
| `@minitui/library` | Saving and relaunching apps of the catalog. | planned |
| `@minitui/cli` | The `minitui` command. The MCP wiring is planned. | partly built |
| `@minitui/test-kit` | Shared test harnesses: real port doubles, a headless host, golden helpers and the merge fixtures. Private. | built |
| `@minitui/integration-tests` | The suites that cross packages: the merge spine end to end, five security files, the render-local parity. Private. | built |

Two seams and one moat:

- **The renderer swap boundary.** Only `renderer-ink` and the CLI may import `ink` or `react`. The rendering backend can change without touching the core.
- **The no-code catalog seam (today).** The spec layer and the catalog are the only way the model's output reaches the screen. Built, not used yet: a model-written app reaches the screen only through the closed engine.
- **The exec moat.** Only `exec` may spawn processes or talk to tool servers. Only `agent-core` may import the model SDK.

## Built with

TypeScript (strict, with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`) on Node, [Ink](https://github.com/vadimdemedes/ink) and [json-render](https://github.com/vercel-labs/json-render) for terminal rendering, the [Vercel AI SDK](https://ai-sdk.dev) for the model loop, [web-tree-sitter](https://github.com/tree-sitter/tree-sitter) with the bash grammar for command parsing, [sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime) for the OS sandbox, and the Model Context Protocol client for lazily attached tool servers. Library versions are pinned once, exactly, in one catalog.

## Engineering practices

- **No test mocks.** A test double is a real implementation of the port, injected through the same seam production uses. A lint gate rejects module mocks, spies, `@ts-ignore`, and casts that hide a type gap.
- **Every gate has a case that proves it can fail.** Boundary lint ships with planted violations. The security suites carry controls that must go red when the protection is removed.
- **Packed tarballs are installed and imported** from a clean consumer (`pnpm pack:check`). Two packages, `agent-core` and `exec`, are not covered yet; `runtime-host` is.
- **Supply chain.** Exact versions only, a seven-day quarantine on freshly published releases, no unvetted install scripts, no lockfile downgrades.
- **Deterministic snapshots.** Terminal golden tests run with a frozen clock. Ink frames render at a fixed width of 100 columns with no row limit; tests that read the terminal size from the environment see 80x24.

## Status

<!-- prettier-ignore -->
| Area | State |
|-|-|
| Ten core packages | Implemented, with unit and boundary tests. Type checks, lint and tests pass locally. `exec` is partial, as above. |
| Kept apps | For apps the model writes, the part that saves an app and each change to it on your disk, lists them and reads them again is built and tested on Linux. No screen uses it yet. |
| CLI | Built, except the MCP wiring. Manual runs of the built `minitui` bin on Linux went end to end against the real model: the prompt, the generated app, the consent box with host values, the merge and a clean exit. Not run on macOS or Windows. |
| Live model traffic | Exercised by hand on Linux through the built bin. The automated tests use an in-process provider. |
| Real sandbox session | A merge of two clips ran through the router and the sandbox on Linux, first with a stand-in for the consent prompt, then from the built bin with a real model and the consent box (the router refuses the merge when the sandbox cannot start). Not run on macOS. |
| Releases | None. The workspace is private and unpublished. |

Expect breaking changes until the first release.

## Development

After [Install](#install):

```bash
pnpm build          # turbo build, all packages
pnpm test           # per-package tests plus the root project
pnpm lint           # eslint, import boundaries, test policy, outbound-text scan
pnpm typecheck      # per-package tsc --noEmit
pnpm typecheck:tsc  # tsc -b, the composite build
```

`pnpm test:all` runs the whole suite in one pass. `pnpm pack:check` builds every package, packs it, and imports the tarball from a clean consumer. Git hooks are installed by `pnpm install` and run the main checks before a commit or a push.

## Contributing

minitui is pre-release and its design is still moving. Questions, bug reports and proposals go to [GitHub issues](https://github.com/erkin98/minitui/issues). Pull requests are accepted once an issue has agreed the change.

A pull request must pass `pnpm lint`, `pnpm typecheck`, `pnpm typecheck:tsc` and `pnpm test:all` (the pre-push hook installed by `pnpm install` runs all of them), use a conventional commit subject (`feat:`, `fix:`, `docs:` and so on), and keep to the rules in [ARCHITECTURE.md](ARCHITECTURE.md).

## License

[Apache-2.0](LICENSE) © 2026 erkin98

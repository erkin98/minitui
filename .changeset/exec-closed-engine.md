---
'@minitui/exec': minor
---

`startApp` runs an app that a model wrote inside a closed engine: quickjs-ng in WebAssembly, in a Node process of its own that has no files, no environment and no other programs. The app can draw, ask for the start of a file in the one folder the person picked, and read the clock. It is ended when it does not answer in time, says too much or asks too much, and its process is gone when `onEnd` is called; a stuck app does not outlive the program that started it. The types `EngineEvent`, `EngineTag`, `EngineEnd`, `EngineSession`, `EngineCallbacks` and `StartApp` are exported with it. The package now ships `engine.wasm`, the child's program and the notices of the software in them.

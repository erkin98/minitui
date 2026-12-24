---
'@minitui/agent-core': minor
---

`createWriter` asks the model for a whole app, or for a change to one, in one call. It gives back the program, a question (the app needs a folder, or the first lines of a file), or why there is none, and what the call counts as spent. It never rejects for a request of its type. The most a call can cost is held in a `SpendStore` before it is sent, and a call that could pass the cap is not sent. `FileLines` are the first lines of one file in the one form that is shown to the person and sent to the model; `folderWords` and `filesIn` describe a folder without a name. An error chunk of a provider can say `refused`: the server turned the request away with a 4xx whose reason was read, so nothing was made or paid for; every other failure counts as the most it can have cost. `createAiSdkProvider` takes an optional `fetch`. `@minitui/sanitizer` is a new dependency.

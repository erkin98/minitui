---
'@minitui/exec': minor
---

`startApp` no longer gives an app any folder it is asked for. The home folder itself and the folders above it, `/proc`, `~/.config`, the folders for keys and the program's own data folder are refused, also behind a link, with an `EngineFolderError` before anything starts; its new field `why` says which reason it was. In a folder an app is given, files known by name to hold secrets (`.env`, `id_rsa`, `*.pem`) are left out of the list, so the app can neither see nor read them. `openFolder` is exported with the types `Folder` and `FolderRefusal`: it lists a folder under the same rules, says how many files were left out, and gives the first 4,096 bytes of a listed file.

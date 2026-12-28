---
'@minitui/cli': patch
---

The part that opens the folder a person picks for an app; nothing uses it yet. It says in plain words why a folder is refused, gives what a model may know of one that is not (how many files of which kinds, their months, their size, never a name), and reads the first lines of one file, without what the end of the read cut off: the last line, or the last word when no other line has text. It also makes a folder of made-up files with the same kinds, months and size, so that a new app can be tried before it sees a real one.

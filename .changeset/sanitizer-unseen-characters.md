---
'@minitui/sanitizer': patch
---

`CONSENT_FORBIDDEN` also holds U+034F, U+17B4 and U+17B5. They draw as nothing, so with one of them in it a file name looks like another file's.

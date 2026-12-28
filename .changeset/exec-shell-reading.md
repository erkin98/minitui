---
'@minitui/exec': minor
---

The permission gate gets stricter; nothing that was refused or asked before is allowed now. At least these forms that were refused ask instead: `env /path/a=b/curl x`, `env -- A=1 x`, `env $HOME=1 x`, and an odd name with a star or `$HOME` behind the `=` (`env a-b=* x`), because `env` reads the word as an assignment; and `env -S` with a text that holds a `=`, as every other `env -S` asks.

A command is refused in every mode where the parser reads other words than `/bin/sh` or bash runs: `&>` and `&>>` (write `>file 2>&1`), a file descriptor that is not one digit (`10>file`, or a word such as `-v2` that touches a redirect), `{name}` touching a redirect, a redirect behind an assignment that ends a pipeline, a command between redirects, a word after `>&-`, braces the grammar joins into one word, a `0` that touches a redirect (`echo x 0>f`, and so `make 0</dev/null`), and `NAME+=value` in the place of a command (`time V+=1 x`). In some of these a network command or a delete went past the hard floor.

A command is also refused in every mode where the shell makes a program or a home of a word that does not show it: a brace list with braces in it (`c{url,{}} ...`, `rm -rf /{home,{}}`), a number with an expansion in it (`rm -rf 1# ${HOME}`), and, behind `nice`, `env` and the like, a program whose path holds a brace list, a star or a variable other than `$HOME`. With `--yolo` some of these ran without a question. Another file name with such braces asks (`cat a{b,{}}`), and `docker ps --format {{.ID}},{{.Names}}` does without quotes.

The command behind `env` and `sudo` is found behind every word with a `=` in it (`env V+=1 curl ...`), and behind `--` and a lone dash. Where the manual of `sudo` does not say how it reads such a word, the command asks. A word with a `=` that the shell can turn into several words, the command among them, is refused: `env $V=1`, `env {A=1,curl} ...`, `env a-b=$V`, `env -- PATH=$PATH:/x ls`. Without the `--` the last one asks, as before.

The hard floor finds a secret place in more spellings: with `//`, `.` and `..` in the path, behind `:`, `,` or `@` (`git show HEAD:.env`, `-v ~/.ssh:/x`), and behind the letters of a short option (`-f.env`). The program's own data folder is found anywhere in a word. A few harmless commands that look like one are refused with them, such as `git show HEAD:.env.example` and `gcc -I.docker x.c`.

These ask in every mode, with no grant that covers them: a relative `rm` beside `chdir` or `popd`, any command beside `read`, `mapfile`, `readarray` or `getopts`, `jobs`, and git with an option before the subcommand that is not on a short list of harmless ones.

A request that holds U+034F, U+17B4 or U+17B5 is refused. No export changes.

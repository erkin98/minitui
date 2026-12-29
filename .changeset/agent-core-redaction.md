---
'@minitui/agent-core': minor
---

`redact` hides more. A test compares it with the earlier search on made-up texts, so that nothing hidden before is shown; only a text that holds at least 31 of the 32 code points from U+FDD0 to U+FDEF, which are never characters, can show up to four characters in front of a key in an address.

- Private keys in the form PGP writes, and a private key that stands right behind another key.
- The host's own pattern hides its whole find, also where a general form covers a part of it.
- A key with characters inside that nobody can see, and a secret behind a line end or a tab that is written out, as in JSON.
- A value in quotes goes whole, blanks included, from 8 to 1,000 characters and when the quote closes on its line. Template values such as `password: "{{ prompt() }}"` go with it, and so can code between a label in quotes and the next quote on its line, such as `log("token:", value, "done")`.
- More names: `secret_key`, `secret_access_key`, `passwd`, names that end in `_pass` or `-pass`, `private_key`, `access_key`, and names in one word (`clientSecret`, `SecretAccessKey`, `accessKey`) when the value is in quotes. A page mark such as `"nextPageToken": "..."` is hidden by this too. A value behind `private_key` or `access_key` is hidden up to its first blank only.
- More forms: any `sk-` key with hyphens, Groq, Hugging Face and GitLab tokens, the login in an `.npmrc`, Azure account keys, authorization headers in JSON, and Bearer credentials with `/`, `+`, `~` or `=` in them.

Two finds that touch are one marker now.

A session takes what the host's own patterns find, the person's API key, out of the words it is given too. The rest of those words goes to the model as it is.

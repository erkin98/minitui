---
'@minitui/agent-core': minor
---

`redact` hides more. A test compares it with the earlier search on made-up texts, so that nothing hidden before is shown.

- Private keys in the form PGP writes, and a private key that stands right behind another key.
- The host's own pattern hides its whole find, also where a general form covers a part of it.
- A key with characters inside that nobody can see, and a secret behind a line end or a tab that is written out, as in JSON.
- A value in quotes goes whole, blanks included, from 8 to 1,000 characters and when the quote closes on its line. Template values such as `password: "{{ prompt() }}"` go with it, and so can code behind a label in quotes, such as `log("token:", value)`.
- More names: `secret_key`, `secret_access_key`, `passwd`, names that end in `_pass` or `-pass`, `private_key`, `access_key`, and names in one word (`clientSecret`, `SecretAccessKey`, `accessKey`) when the value is in quotes. A page mark such as `"nextPageToken": "..."` is hidden by this too.
- More forms: any `sk-` key with hyphens, Groq, Hugging Face and GitLab tokens, the login in an `.npmrc`, Azure account keys, authorization headers in JSON, and Bearer credentials with `/`, `+`, `~` or `=` in them.

Two finds that touch are one marker now.

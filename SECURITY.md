# Security policy

## Supported versions

ScrapeLoom is pre-1.0. Security fixes are made in the latest released version of `@scrapeloom/core` and `@scrapeloom/definitions` only.

## Reporting a vulnerability

Please **do not** open a public issue for security problems. Report them privately through [GitHub's private vulnerability reporting](https://github.com/andrewkucz/scrapeloom/security/advisories/new).

Include a description of the issue, the affected version, and a minimal definition or input that reproduces it. You should receive a response within a week. Once a fix is released, the advisory will be published with credit to the reporter, unless you prefer to stay anonymous.

## Scope

ScrapeLoom runs scraper definitions that may come from untrusted sources and parses untrusted pages. Issues in scope include, for example:

- code execution from a definition or a fetched page (ScrapeLoom never executes page scripts);
- secrets (headers, tokens, input values) leaking into reports, errors, logs, or recorded fixtures despite redaction;
- requests escaping the limits a definition or `RunOptions` set;
- denial of service through small inputs that cause unbounded work.

See the security model in [docs/architecture.md](./docs/architecture.md).

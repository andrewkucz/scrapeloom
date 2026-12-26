# @scrapeloom/cli

The `scrapeloom` command: run, validate, health-check, and test [ScrapeLoom](https://github.com/andrewkucz/scrapeloom) definitions, inspect pages, and use the library's standalone utilities from a terminal, a shell script, or CI.

Definitions can come from a JSON or YAML file or URL, from inline JSON or YAML on the command line, from stdin, or from the [curated catalog](https://github.com/andrewkucz/scrapeloom/blob/main/packages/definitions/README.md).

```sh
npm install --global @scrapeloom/cli
scrapeloom --help
```

It needs Node.js 22.18 or later, and includes `@scrapeloom/core`, `@scrapeloom/definitions`, and YAML support.

## Quick start

```sh
# A curated definition, with typed inputs.
scrapeloom run npm-package -i name=left-pad
scrapeloom run github-repository -i owner=nodejs -i repo=node --format yaml

# A definition written inline.
scrapeloom run '{"name":"title","source":{"type":"html","url":"{+url}"},"extract":{"css":"title"},"example":"Example Domain"}' \
  --url https://example.com

# What does a page contain? Save a verified definition for it.
scrapeloom inspect https://shop.example/products/lamp
scrapeloom inspect https://shop.example/products/lamp -s 1 --format yaml > lamp.yaml

# Validate it, record fixtures, test offline, and check it against the live site.
scrapeloom validate lamp.yaml
scrapeloom run lamp.yaml --example --record lamp.fixtures.json
scrapeloom test lamp.yaml --fixtures lamp.fixtures.json
scrapeloom check lamp.yaml
```

## Commands

| Command                                       | Library equivalent                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `run <definition>`                            | `run()`, `runWithReport()`                                                                  |
| `validate <definition...>`                    | `validateDefinition()`, `parseDefinition()`                                                 |
| `check <definition...>`                       | `checkScraper()`, `checkScrapers()`                                                         |
| `test <definition>`                           | `testScraper()` from `@scrapeloom/core/testing`                                             |
| `convert <definition>`                        | JSON ⇄ YAML                                                                                 |
| `inspect <url\|file\|->`                      | `inspect()`                                                                                 |
| `embedded`, `metadata`, `flight`, `bot-check` | `discoverEmbeddedData()`, `extractPageMetadata()`, `parseFlight()`, `detectBotProtection()` |
| `definitions [list\|show <name>]`             | `catalog`, `getDefinition()`                                                                |
| `find <url>`                                  | `findDefinitions()`                                                                         |
| `match <definition> <url>`                    | `matchDefinitionUrl()`                                                                      |
| `template <template>`                         | `expandUriTemplate()`, `parseUriTemplate()`                                                 |
| `link-header <value>`                         | `parseLinkHeader()`                                                                         |
| `schema`                                      | the definition JSON Schema                                                                  |

Run `scrapeloom help <command>` for every option of a command. Exit codes: `0` success, `1` a failed run, check, or test, `2` a usage error.

## Documentation

The full reference, with every option, the definition and input syntax, fixtures, output formats, and recipes, is [docs/cli.md](https://github.com/andrewkucz/scrapeloom/blob/main/docs/cli.md).

## License

[MIT](https://github.com/andrewkucz/scrapeloom/blob/main/LICENSE)

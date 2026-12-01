# Contributing

Thank you for helping. This project follows a [Code of Conduct](CODE_OF_CONDUCT.md), and by taking part you agree to it.

Do not report security problems in an issue or pull request. Follow [SECURITY.md](SECURITY.md).

## Before you start

1. Read [docs/SRS.md](docs/SRS.md) to see what is required and what is out of scope.
2. Search [open and closed issues](https://github.com/MAnasLatif/wa-mcp/issues?q=is%3Aissue). If none matches, create one.
3. For anything larger than a small fix, wait for agreement on the issue before you write code.

Never put secrets, phone numbers, message content or session files in an issue, commit, test or log.

## Set up

Follow the setup steps in the [README](README.md#develop). `pnpm install` also installs the Git hooks.

## Make a change

1. Fork the repository and create a branch from `main`, named with the issue number: `feat/12-short-description` or `fix/12-short-description`.
2. Keep the change to one issue. Put unrelated problems in their own issue.
3. Add or update tests, including failure paths and edge cases.
4. Update the documentation and `.env.example` in the same change.
5. Run `pnpm verify`.

Before you add a dependency, check that the project or Node.js cannot already do the job. Versions are exact, releases younger than seven days are refused, and dependencies may not run install scripts.

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org), with a scope and a reference to the issue:

```text
feat(config): accept a custom port

Refs: #12
```

- **Types:** `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style`, `test`
- **Scopes:** `accounts`, `auth`, `ci`, `config`, `deploy`, `deps`, `docs`, `media`, `repo`, `srs`, `storage`, `tools`, `webhooks`

Make one logical change per commit, and leave the project working after each one.

## Open a pull request

1. Fill in the template. Link the issue with `Refs #12`, not `Closes #12`, because an issue closes only after the change is verified on `main`.
2. State which checks you ran and what you could not verify.
3. The verification workflow runs on every pull request and must pass before merging. A maintainer may need to approve its first run.

Pull requests are merged with a merge commit or rebased, so each of your commits is kept.

## Release

1. Set the version in `package.json`, and move the unreleased part of `CHANGELOG.md` under it. Tests keep the version in the README, `compose.yaml` and `.env.example` the same.
2. After the pull request is merged and its checks passed, a maintainer pushes the tag `vX.Y.Z`. The workflow publishes the image and the release, with that part of the changelog as its notes.

## Issue status

| Label | Meaning |
|---|---|
| `status: todo` | Created, work has not started |
| `status: in progress` | Work has started |
| `status: in review` | Committed, and checks pass |
| `status: done` | Reviewed, merged into `main` and verified |
| `status: blocked` | Cannot continue, with the reason in a comment |

## License

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).

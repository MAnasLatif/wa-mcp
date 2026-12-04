# Report a problem to the project

Use this when a problem stays after [troubleshooting.md](troubleshooting.md), when the server does something wrong, when the user wants a feature, or when they have a question that this skill cannot answer. The project is open source at <https://github.com/MAnasLatif/wa-mcp>, and its developers fix what users report there.

Tell the user, in plain words: "This looks like something the developers should fix. I can write a report for the project. You will see it before anything is sent." Then follow the steps.

## 1. Choose the kind of report

| The user has | Form | Never |
|---|---|---|
| Something that does not work | Bug report, `bug.yml` | |
| A wish for something new | Feature request, `feature.yml` | |
| A question this skill cannot answer | Question, `question.yml` | |
| A security problem, such as someone reaching messages or an account without permission, or a leaked secret caused by the server | Private report at <https://github.com/MAnasLatif/wa-mcp/security/advisories/new> | A public issue |

A number blocked by WhatsApp is not something the project can undo; tell the user to contact WhatsApp. Problems in WhatsApp itself or in an AI app belong to them.

## 2. Search first

Search open and closed issues with two or three words from the error, for example:

```bash
gh issue list --repo MAnasLatif/wa-mcp --state all --search "Invalid configuration PUBLIC_URL" --limit 10
```

Without `gh`, open `https://github.com/MAnasLatif/wa-mcp/issues?q=` followed by the words. When an issue matches:

- **Closed and fixed:** tell the user which version fixed it, and offer to update ([maintain.md](maintain.md)).
- **Open:** give the user its link, so they can follow it, and offer to add their details as a comment, which helps the developers.

Write a new report only when nothing matches.

## 3. Collect the facts

Gather these yourself where you can, and ask the user only for what you cannot find:

- **Version:** `docker compose exec wa-mcp node -p "require('/app/package.json').version"` in the server's folder.
- **Where it runs:** cloud provider and machine size, or this computer and its system, such as macOS 15 or Windows 11 with Docker Desktop.
- **Docker:** `docker --version` and `docker compose version`.
- **AI app:** such as Claude Desktop, Claude Code, Codex or ChatGPT, and whether it signs in or uses the access token.
- **What happened, what should have happened, and the steps** that lead to it.
- **Evidence:** the error message, and the lines around it from `docker compose logs --tail 100 wa-mcp`.

## 4. Remove private data

The issue is public. Before you show the draft, remove or replace:

| Remove | Replace with |
|---|---|
| Secrets: the access token, the owner password, tunnel tokens, webhook secrets and headers, anything from `.env` | Nothing. Never include them |
| Phone numbers and WhatsApp IDs, such as `923001234567@c.us` | `+00 000 0000000`, `<number>@c.us` |
| Names of contacts and groups, message text, file names | "a contact", "a group", "a message" |
| QR codes, pairing codes, links to sign-in, approval, media or webhook pages | Nothing |
| The user's domain and server address | `wa.example.com`, unless the user wants it shown |
| Session files and backups | Never attach them |

Read every line of the evidence again after this. When in doubt, leave the line out.

## 5. Write the draft

Use the headings of the form, so that the developers find everything. For a bug:

````markdown
### Current behavior

What happens, and what the user was doing.

### Required behavior

What should happen.

### Steps to reproduce

1. …
2. …

### Environment

- Version: 0.5.0
- Hosting: Hetzner Cloud, 2 GB, Ubuntu 24.04
- Docker: 29.1, Compose 2.40
- MCP client: Claude Desktop, signed in
- Set up with the wa-mcp-setup skill

### Evidence

```text
Error lines, with private data removed
```
````

For a feature, use the headings **Background**, **Current behavior**, **Required behavior**, **Scope and out of scope** and **Acceptance criteria**. For a question, **Question** and **What you have read or tried**. Give the report a short title that names the problem, such as "Sign-in page shows no QR code on Windows".

Show the user the title and the whole draft, and ask them to check it. Change it until they are happy.

## 6. Send it

First check whether GitHub is connected: `gh auth status` says "Logged in", or you have a GitHub tool that can create issues.

### GitHub is connected

Ask: "Shall I report this to the project for you, from your GitHub account? The developers will see it, and you can follow it there." Only after a clear yes:

```bash
gh issue create --repo MAnasLatif/wa-mcp --title "TITLE" --body-file report.md
```

Write the draft to a temporary file first, and delete it afterwards. Do not add labels; the developers add them. Give the user the link that the command prints. To add details to an existing issue instead, use `gh issue comment NUMBER --repo MAnasLatif/wa-mcp --body-file report.md`, after the same yes.

### GitHub is not connected

Guide the user, one step at a time:

1. Sign in at <https://github.com>, or create a free account there.
2. Open the form. Give them a link that fills it in already: the form's address with the title and fields as query parameters, URL-encoded. For a bug, `https://github.com/MAnasLatif/wa-mcp/issues/new?template=bug.yml&title=…&current=…&required=…&steps=…&environment=…&evidence=…`. The field names are `current`, `required`, `steps`, `environment` and `evidence` for `bug.yml`; `background`, `current`, `required`, `scope`, `acceptance`, `technical`, `testing` and `dependencies` for `feature.yml`; and `question` and `tried` for `question.yml`. GitHub answers a link that is too long with `414 URI Too Long`, so keep it short: leave long evidence out of it, and give that text to the user to paste instead. If the link fails, give them the plain form, such as `https://github.com/MAnasLatif/wa-mcp/issues/new?template=bug.yml`, and the text of each field to paste.
3. Check that each field is filled, tick the boxes at the end, after checking that no private data is left, and choose **Create**.
4. Send you, or keep, the link of the new issue.

## 7. Set expectations

Tell the user honestly:

- Volunteers maintain the project, so there is no promised time for a reply or a fix.
- They can follow the issue, and GitHub tells them when someone answers. They should answer questions from the developers there.
- When a fix is released, you can update their server ([maintain.md](maintain.md)).
- Meanwhile, offer any workaround you know.

# Security Policy

This server holds WhatsApp sessions and private conversations, so security reports come first. The [threat model](docs/ARCHITECTURE.md#threat-model) lists the known threats and how each is handled.

## Supported versions

Only the latest release receives security fixes. Update before you report a problem, and read the [release notes](https://github.com/MAnasLatif/wa-mcp/releases).

## Report a vulnerability

**Do not open a public issue.** Report it privately through GitHub:

1. Open the [Security tab](https://github.com/MAnasLatif/wa-mcp/security) of this repository.
2. Select [**Report a vulnerability**](https://github.com/MAnasLatif/wa-mcp/security/advisories/new).

Include the affected version or commit, the steps to reproduce, and the impact. Remove secrets, phone numbers and message content.

We reply as soon as we can. Please give us a reasonable time to fix the problem before you publish it. We credit reporters in the advisory unless they prefer otherwise.

## Scope

In scope:

- Access to an account, message or file without authorization, including one account reaching another, or a client using what the owner did not allow it
- Sending or deleting without the required confirmation
- Exposure of session data, tokens, encryption keys or secrets
- Received messages that cause actions which bypass permissions or confirmation

Out of scope:

- Blocking of a number by WhatsApp
- Problems in WhatsApp, or in a dependency with no effect on this project
- A deployment where the owner has published their own secrets

Report a problem in a dependency to its maintainers first.

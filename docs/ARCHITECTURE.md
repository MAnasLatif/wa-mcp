# Architecture

The design of the server, and how it is deployed and recovered. Requirements and decisions are in [SRS.md](SRS.md). Journeys are in [USERFLOW.md](USERFLOW.md).

**Implemented:** startup configuration. **Planned:** everything else. A planned part describes the intended design and may change until it is built and tested.

## Overview

```mermaid
flowchart LR
    clients["MCP clients"] -->|"Streamable HTTP"| access
    owner["Owner's browser"] -->|"HTTPS"| pages

    subgraph server["One server process"]
        access["Access: OAuth and tokens"] --> tools["MCP tools"]
        tools --> policy["Permissions and confirmation"]
        policy --> accounts["Account manager"]
        pages["Temporary pages: QR and approval"] --> policy
        pages --> accounts
        accounts --> storage["Session storage"]
    end

    accounts --> a["Browser, account A"]
    accounts --> b["Browser, account B"]
    a --> whatsapp["WhatsApp Web"]
    b --> whatsapp
    storage -->|"Encrypted backups"| r2["Cloudflare R2"]
```

## Parts

| Part | Responsibility | State |
|---|---|---|
| Configuration | Read and validate environment variables at startup | Implemented |
| Access | Authenticate every client and give it its permissions | Planned |
| MCP tools | Validate input, and separate reading, writing and destructive actions | Planned |
| Permissions and confirmation | The only place that decides whether an action may run | Planned |
| Account manager | Life cycle, isolation and recovery of each account | Planned |
| Session storage | Encrypt, back up, restore and lock sessions | Planned |
| Media | Short-lived links and unmodified inline content | Planned |
| Temporary pages | QR codes, pairing codes and approvals | Planned |

Dependencies point one way: tools, then policy, then accounts, then storage. Tools never reach WhatsApp directly, so no tool can skip permissions or confirmation.

## Configuration

`src/config` reads environment variables once at startup. It reports every problem together, names the variable, and never prints a value. The process ends with exit code 1 when anything is invalid. The variables are listed in [`.env.example`](../.env.example).

## Trust boundaries

| Boundary | Rule |
|---|---|
| Client to server | Every request is authenticated, and limited to the permissions of that client |
| Tool input | Validated against a schema before use |
| WhatsApp to server | Received content is untrusted data, never instructions |
| Server to R2 | Sessions are encrypted before upload, with a key that R2 never receives |
| Account to account | Separate browser, profile and storage prefix |
| Approval | Given by the owner outside the conversation, so that a client cannot grant it |

## Session storage

The design works around three behaviors of RemoteAuth in whatsapp-web.js 1.34.8:

| Library behavior | Design |
|---|---|
| Deletes the stored session on several connection states, including conflict | The store keeps recoverable copies, and deletes them only on removal or a confirmed logout |
| Does not catch a failed periodic backup, which would end the process | The store never rejects a backup. It records the failure and reports it |
| Makes no backup on shutdown, and the first one only 60 seconds after login | A clean shutdown backs up every session that is ready |

Only one copy of an account may run. Before an account starts, the server takes a lease in R2 with a conditional write, which R2 evaluates atomically. Without the lease it does not start the account.

## Sending

A send is recorded before it is handed to WhatsApp. If the result is unknown, the server reports it as unknown and never repeats it, because a repeated message cannot be taken back.

## Environments

Development, staging and production use separate R2 buckets, encryption keys and WhatsApp numbers. `NODE_ENV` names the environment, and production requires HTTPS.

## Deployment

Planned in [issue 4](https://github.com/MAnasLatif/wa-mcp/issues/4). Deployment and rollback are documented here before the first release.

## Recovery

| Event | Recovery |
|---|---|
| Process or container restart | Restore every account from its latest backup |
| Failed restore | Use the previous recoverable copy, then ask for a new QR code |
| Session revoked by WhatsApp | Ask for a new QR code or pairing code |
| Lost encryption key | Sessions cannot be restored. Connect every account again |
| Unfinished send | Report it as unknown, and let the owner check the chat |

Restoring from a backup must be tested before the first release. Rolling back the code does not roll back stored sessions, so a release must be able to read the sessions of the version before it.

## Verification

`pnpm verify` runs the format and lint check, type check, tests and build. Git hooks run part of it before each commit and all of it before each push. A workflow runs it, together with a dependency audit, on every pull request and every push to `main`. Pull requests from forks run with a read-only token and no secrets. Code analysis runs on every push to `main`.

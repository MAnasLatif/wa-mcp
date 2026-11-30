# Architecture

The design of the server, and how it is deployed and recovered. Requirements and decisions are in [SRS.md](SRS.md). Journeys are in [USERFLOW.md](USERFLOW.md).

**Implemented:** startup configuration, the HTTP endpoint and its access token, and accounts that sign in with a QR code. **Planned:** everything else. A planned part describes the intended design and may change until it is built and tested.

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
    storage -->|"Encrypted backups"| blob["Vercel Blob, private store"]
```

## Parts

| Part | Responsibility | State |
|---|---|---|
| Configuration | Read and validate environment variables at startup | Implemented |
| Access | Authenticate every client and give it its permissions | Static token implemented. OAuth and permissions planned |
| HTTP endpoint | Check the host, origin, token and size of every request before the protocol sees it | Implemented |
| MCP tools | Validate input, and separate reading, writing and destructive actions | Account tools implemented |
| Permissions and confirmation | The only place that decides whether an action may run | Planned |
| Account manager | Life cycle, isolation and recovery of each account | Life cycle and isolation implemented |
| WhatsApp adapter | The only part that uses whatsapp-web.js | Implemented for connecting |
| Session storage | Encrypt, back up, restore and lock sessions | Planned |
| Media | Short-lived links and unmodified inline content | Planned |
| Temporary pages | QR codes, pairing codes and approvals | Planned |

Dependencies point one way: tools, then policy, then accounts, then storage. Tools never reach WhatsApp directly, so no tool can skip permissions or confirmation.

## Configuration

`src/config` reads environment variables once at startup. It reports every problem together, names the variable, and never prints a value. The process ends with exit code 1 when anything is invalid. The variables are listed in [`.env.example`](../.env.example).

## HTTP endpoint

`src/server` serves two paths. `/health` answers without a token and reveals only that the process runs. `/mcp` checks the host, the origin and the token, in that order, and then hands the request to the MCP SDK, with a limit of 1 MiB.

The SDK keeps no state between requests, so every request gets its own protocol server and clients cannot affect each other. Both the current and the previous protocol revision are served. Outside development, only the host in `PUBLIC_URL` is accepted. TLS is ended by a reverse proxy or the hosting provider.

Logs are lines of JSON. They hold identifiers, states and counts, and never tokens, paths that are not known, or content.

## Accounts

`src/accounts` manages accounts and knows nothing about a browser. `src/whatsapp` connects one account through whatsapp-web.js, with its own browser process and profile.

- Connecting and disconnecting an account run one after another, so a profile is never open twice and no browser is left behind.
- Events of an earlier session are ignored.
- An account that fails is closed and reports why. Other accounts are not affected.
- whatsapp-web.js runs its event handlers detached. A rejection that nobody handles is logged and does not end the process, because it would disconnect every account.
- A QR code is returned only as an image, and stops being offered after ten codes without a sign-in.

Until session storage exists, accounts are forgotten on a restart, and removing an account is not possible. Profiles stay in `DATA_DIRECTORY`, which must be protected like a password.

## Dependencies

whatsapp-web.js depends on releases with known vulnerabilities. `pnpm-workspace.yaml` replaces those that have a fix. `extract-zip` has none and is not installed, because it only unpacks a browser that Puppeteer downloads, and this server never downloads one. Check these replacements whenever whatsapp-web.js is updated.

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

The design works around four behaviors of RemoteAuth in whatsapp-web.js 1.34.8:

| Library behavior | Design |
|---|---|
| Deletes the stored session on several connection states, including conflict | The store keeps recoverable copies, and deletes them only on removal or a confirmed logout |
| Does not catch a failed periodic backup, which would end the process | The store never rejects a backup. It records the failure and reports it |
| Reports a session as restored before every file is written, so the browser can open an incomplete one | The restore waits until every file is closed, and checks the result before the browser starts |
| Makes no backup on shutdown, and the first one only 60 seconds after login | A clean shutdown backs up every session that is ready |

Sessions go to a private Vercel Blob store, encrypted before upload. On Vercel the connection to the store provides short-lived OIDC credentials; elsewhere `BLOB_READ_WRITE_TOKEN` is used.

Only one copy of an account may run. Before an account starts, the server takes a lease in the store: creating the lease fails when it exists, and renewing it uses `ifMatch` with its ETag, so a second copy cannot take it. Without the lease it does not start the account.

## Sending

A send is recorded before it is handed to WhatsApp. If the result is unknown, the server reports it as unknown and never repeats it, because a repeated message cannot be taken back.

## Environments

Development, staging and production use separate Blob stores, encryption keys and WhatsApp numbers. `NODE_ENV` names the environment, and production requires HTTPS.

## Deployment

The `Dockerfile` builds the server in one stage and copies only the compiled code and the production dependencies into the image, which adds Debian's Chromium and `tini`. The process runs as the user `node`, `tini` forwards signals and collects the processes that browsers leave behind, and the health check calls `/health`. `compose.yaml` runs the image with 512 MB of memory, no swap and a tenth of a processor, without capabilities, and with a volume for the browser profiles.

The default profile of container runtimes blocks the user namespaces that the sandbox of Chromium needs, and its setuid helper fails without extra capabilities. The image therefore sets `CHROME_SANDBOX=off` (decision D13). Where the host allows user namespaces, `CHROME_SANDBOX=on` restores the sandbox.

Chromium normally starts a process for every site and several helpers. Without swap, that exceeded 512 MB while loading WhatsApp Web and the container was killed. `CHROME_LOW_MEMORY=on` runs Chromium in one process without site isolation (decision D16). The image also starts Chromium at the lowest priority, because with a tenth of a processor it otherwise took all of it, and the server missed its health checks for three minutes.

Measured with one account before signing in, 512 MB and no swap:

| Processor | Chromium | Until the QR code | Highest memory of the container |
|---|---|---|---|
| 1 | default | none, killed for memory | 512 MB |
| 1 | `CHROME_LOW_MEMORY=on` | 14 s | 446 MB |
| 0.1 | `CHROME_LOW_MEMORY=on`, lowest priority | 201 s | 435 MB |

With the lowest priority, 2 of 58 health checks took longer than 5 seconds, at most 6 seconds, and the health check of Docker stayed healthy.

### Small hosts

Measured on a hosted container with 512 MB, no swap and a tenth of a processor, with `CHROME_LOW_MEMORY=on`:

- The server alone uses about 60 MB. The first QR code arrived 70 to 75 seconds after connecting, with up to 475 MB in use.
- WhatsApp Web did not replace the code in two to four minutes, while with a full processor it does after 60 seconds and then every 20. A code 90 seconds old still worked once, and was rejected another time.
- The sign-in finished two to three minutes after the scan. A connected account used 470 to 490 MB and the whole processor.
- Disconnecting and connecting again in the same process reached 505 MB. The host's health check then timed out after 5 seconds and the host restarted the container, which lost every account.

One account fits, slowly. Such a host is enough to try the server, not to rely on it. Every restart loses the sessions until session storage exists.

### Vercel

Vercel builds the root `Dockerfile` with the `container` framework preset and runs the image in its Container Runtime, which is in beta (decision D18). Every push to `main` deploys to production. Preview deployments are off.

```mermaid
flowchart LR
    push["Push to main"] --> build["Vercel builds the Dockerfile"]
    build --> deployment["Production deployment"]
    deployment --> domain["Production domain, public"]
    deployment --> urls["Deployment URLs and other aliases, behind Vercel Authentication"]
```

| Setting | Value |
|---|---|
| Framework preset | `container` |
| `NODE_ENV` | `production` |
| `PORT` | `3000`, because the image runs as `node` and cannot bind the default port 80 |
| `PUBLIC_URL` | The production domain. The server answers 403 on every other host |
| `MCP_ACCESS_TOKEN`, `SESSION_ENCRYPTION_KEY` | Sensitive variables. Vercel never shows their values again |

`CHROME_LOW_MEMORY` stays off, because a function on the Hobby plan has 2 GB and one processor. Measured on the first deployment: the build took about two minutes, an MCP client connected in under a second, and the first QR code arrived 8 seconds after connecting.

The runtime runs the image as a function, with these limits:

- An instance stops after about five minutes without requests, and a request lasts at most 300 seconds on Hobby, streams included. Until session storage exists (#11), a stopped instance loses every account.
- Vercel can run more than one instance. Accounts live in the memory of one instance, so a request that reaches another instance does not see them.
- A request body can be at most 4.5 MB.

To roll back, promote the previous production deployment in the Vercel dashboard (Instant Rollback) or run `vercel rollback`. A rollback changes the code only. Variables stay as they are, and stored sessions are not touched.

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

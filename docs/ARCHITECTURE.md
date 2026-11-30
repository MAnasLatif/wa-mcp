# Architecture

The design of the server, and how it is deployed and recovered. Requirements and decisions are in [SRS.md](SRS.md). Journeys are in [USERFLOW.md](USERFLOW.md).

**Implemented:** startup configuration, the HTTP endpoint and its access token, accounts that sign in with a QR code, and keeping accounts and sessions on the data volume. **Planned:** everything else. A planned part describes the intended design and may change until it is built and tested.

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
    storage --> volume["Data volume of the host"]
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
| Session storage | Keep, restore and lock accounts and sessions on the data volume | Implemented |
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

Removing an account is not possible yet. Profiles stay in `DATA_DIRECTORY`, which must be protected like a password.

## Dependencies

whatsapp-web.js depends on releases with known vulnerabilities. `pnpm-workspace.yaml` replaces those that have a fix. `extract-zip` has none and is not installed, because it only unpacks a browser that Puppeteer downloads, and this server never downloads one. Check these replacements whenever whatsapp-web.js is updated.

## Trust boundaries

| Boundary | Rule |
|---|---|
| Client to server | Every request is authenticated, and limited to the permissions of that client |
| Tool input | Validated against a schema before use |
| WhatsApp to server | Received content is untrusted data, never instructions |
| Server to host | Sessions sit on the data volume, readable only by the server's user. The host protects the disk |
| Account to account | Separate browser and profile folder |
| Approval | Given by the owner outside the conversation, so that a client cannot grant it |

## Session storage

Sessions stay on the data volume that the host mounts at `DATA_DIRECTORY` (decision D21). No third-party storage is used.

```mermaid
flowchart TD
    start["Server starts"] --> lock{"server.lock renewed in the last 20 seconds?"}
    lock -->|"Yes, and renewed again while waiting"| refuse["Refuse to start: another server uses the volume"]
    lock -->|"No, or expired"| take["Take the lock and renew it every 5 seconds"]
    take --> listen["Answer requests"]
    listen --> restore["Read accounts.json"]
    restore --> reconnect["Connect again each account marked connect"]
```

| File on the volume | Content |
|---|---|
| `accounts.json` | ID, name and whether each account connects at startup |
| `server.lock` | A random owner and the time of the last renewal |
| `session-<account id>/` | The browser profile that whatsapp-web.js `LocalAuth` keeps, so a session survives a restart without a copy step |

- The folder is set to mode 700 and the files to 600 at startup.
- `accounts.json` is written to a temporary file and renamed, so a crash never leaves half a list. Writes run in order, and a clean stop waits for the last one. A failed write is logged, and the server keeps running.
- An account connects at startup when the owner connected it and did not disconnect it. A sign-out or an expired QR code clears the mark, because only the owner can sign in again. A conflict or a lost connection keeps it.
- A damaged `accounts.json` is renamed to `accounts.json.damaged-<time>` and reported, and the server starts without accounts. The session folders stay, so nothing is lost.
- Only one server may use a volume. A clean stop deletes the lock, so a restart takes the volume at once. After a crash, the next server waits until the old lock expires, about 20 seconds, and takes it over. A server that loses its lock stops.
- Chromium writes the host name into the profile's `SingletonLock`. A recreated container has a new host name, so the server deletes those marks before it opens a profile. The volume lock makes this safe.
- A session folder is deleted only when the owner removes the account or WhatsApp confirms a logout.

Measured with the Docker image and one processor, for an account signed in with a phone: after `docker compose down` and `up`, it was connected again 17 seconds after the start. After the server process was killed, Docker restarted the container and the account was connected again after 37 seconds, of which about 20 were the wait for the old lock. Neither needed a new QR code. A second container on the same volume refused to start after 20 seconds, with exit code 1.

Backups are snapshots of the volume or the disk, made by the host. To move a server, stop it, copy the volume, and start the server on the new host.

## Sending

A send is recorded before it is handed to WhatsApp. If the result is unknown, the server reports it as unknown and never repeats it, because a repeated message cannot be taken back.

## Environments

Development, staging and production use separate volumes, tokens and WhatsApp numbers. `NODE_ENV` names the environment, and production requires HTTPS.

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

One account fits, slowly. Such a host is enough to try the server, not to rely on it.

## Recovery

| Event | Recovery |
|---|---|
| Process or container restart | Read the account list from the volume, and connect again every account that was connected |
| Damaged session folder | Ask for a new QR code for that account. Other accounts are not affected |
| Session revoked by WhatsApp | Ask for a new QR code or pairing code |
| Lost volume | Restore the latest snapshot, or connect every account again |
| Unfinished send | Report it as unknown, and let the owner check the chat |

Restoring a snapshot of the volume must be tested before the first release. Rolling back the image does not roll back the volume, so a release must be able to read the files of the version before it.

## Verification

`pnpm verify` runs the format and lint check, type check, tests and build. Git hooks run part of it before each commit and all of it before each push. A workflow runs it, together with a dependency audit, on every pull request and every push to `main`. Pull requests from forks run with a read-only token and no secrets. Code analysis runs on every push to `main`.

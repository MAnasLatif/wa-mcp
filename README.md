<div align="center">

<img src="assets/logo-512.png" alt="WhatsApp MCP Server logo" width="128">

# WhatsApp MCP Server

**Use your WhatsApp accounts from ChatGPT, Claude, Codex or any MCP client, on a server that you own.**

[![CI](https://github.com/MAnasLatif/wa-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/MAnasLatif/wa-mcp/actions/workflows/ci.yml)
[![CodeQL](https://github.com/MAnasLatif/wa-mcp/actions/workflows/codeql.yml/badge.svg)](https://github.com/MAnasLatif/wa-mcp/actions/workflows/codeql.yml)
[![Release](https://img.shields.io/github/v/release/MAnasLatif/wa-mcp?sort=semver)](https://github.com/MAnasLatif/wa-mcp/releases)
[![Container](https://img.shields.io/badge/image-ghcr.io%2Fmanaslatif%2Fwa--mcp-2496ED?logo=docker&logoColor=white)](https://github.com/MAnasLatif/wa-mcp/pkgs/container/wa-mcp)
[![Node.js](https://img.shields.io/badge/node-26-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![License: MIT](https://img.shields.io/github/license/MAnasLatif/wa-mcp)](LICENSE)

[Set up with your AI](#set-up-with-your-ai) · [Quick start](#quick-start) · [Features](#features) · [Tools](#tools) · [Webhooks](#webhooks) · [Docs](docs/ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md)

</div>

> [!IMPORTANT]
> **Version 0.3, early development.** Reading, sending, files, groups, channels and statuses were tested with a real account. Claude Desktop was tested with the access token, and Claude Code, Codex and ChatGPT with OAuth. The sign-in page and webhooks were tested with a real phone and Claude Code. Progress is tracked in the [issues](https://github.com/MAnasLatif/wa-mcp/issues).

> [!WARNING]
> This project uses [whatsapp-web.js](https://wwebjs.dev), an unofficial library. It is not affiliated with or endorsed by WhatsApp or Meta, and WhatsApp may block a number that uses it. Do not test with a number you cannot afford to lose.

## Set up with your AI

**The easiest way to set up: give the setup skill to your AI assistant, and it sets up everything for you.** You do not need to know servers or Docker. The assistant asks a few plain questions, then runs the server on a cloud server or on your own computer, connects WhatsApp and your AI apps, and tests them with you. Later, ask it anything about the server, such as how to connect another app, what webhooks are for, or how to update.

1. Install the skill. Run this in a terminal, or ask your assistant to run it:

   ```bash
   npx skills add MAnasLatif/wa-mcp --skill wa-mcp-setup -g
   ```

2. Ask your assistant:

   > Set up the WhatsApp MCP server for me.

Your assistant cannot install skills? Paste this instead:

> Read https://raw.githubusercontent.com/MAnasLatif/wa-mcp/main/skills/wa-mcp-setup/SKILL.md and follow it to set up the WhatsApp MCP server for me.

An assistant that can run commands, such as Claude Code, Codex or Cursor, does the setup itself. A chat-only assistant guides you step by step instead. The owner password, which approves risky actions, stays with you: the assistant offers you to set it yourself, so that it never sees it. The skill is published on [skills.sh](https://skills.sh), and lives in [skills/wa-mcp-setup](skills/wa-mcp-setup/SKILL.md). To do it by hand, follow the [Quick start](#quick-start).

## Contents

- [Set up with your AI](#set-up-with-your-ai)
- [Features](#features)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Run your own server](#run-your-own-server)
- [Maintain your server](#maintain-your-server)
- [Tools](#tools)
- [Webhooks](#webhooks)
- [Limitations](#limitations)
- [Develop](#develop)
- [Contributing](#contributing)

## Features

| | |
|---|---|
| **Your own server** | You deploy it, and your data stays with you. The project runs no central service. |
| **Many accounts** | Connect personal, WhatsApp Business app and company numbers to one server. |
| **Any MCP client** | ChatGPT, Claude, Codex and others, over OAuth or an access token. The server contains no AI; your client does the thinking. |
| **79 tools** | Chats, messages, files, polls, events, groups, channels, statuses, labels and profiles. |
| **Content unchanged** | Files and text reach the client exactly as WhatsApp delivered them. |
| **Approval based on risk** | Deletes, bulk sends and new recipients need your password on your own page, outside the conversation. |
| **Simple pages** | Sign in with a QR code that updates itself, and approve actions on light, fast pages that work on any phone. |
| **Webhooks** | Your own system hears about new messages from the chats you choose, at once. |
| **Runs anywhere with Docker** | One published image for amd64 and arm64, HTTPS by Caddy, and sessions on a volume. |

The full requirements are in [docs/SRS.md](docs/SRS.md).

## How it works

```mermaid
flowchart LR
    client["AI client<br>ChatGPT, Claude, Codex"] -->|"MCP over HTTPS"| server["WhatsApp MCP Server<br>on your server"]
    you["You, in a browser"] -->|"Sign in and approve"| server
    server -->|"WhatsApp Web, one browser per account"| whatsapp["WhatsApp"]
    server -->|"Webhook: a new message arrived"| system["Your own system"]
```

Your AI client asks; the server reads and sends through WhatsApp Web for each of your accounts. Anything risky waits for your password on a page of your own server, which no client can open for you.

## Quick start

On a Linux server with Docker and a domain that points at it:

```bash
mkdir -p ~/wa-mcp && cd ~/wa-mcp
curl -fsSLO https://github.com/MAnasLatif/wa-mcp/releases/latest/download/compose.yaml
curl -fsSLO https://github.com/MAnasLatif/wa-mcp/releases/latest/download/chromium-seccomp.json
curl -fsSL -o .env https://github.com/MAnasLatif/wa-mcp/releases/latest/download/env.example
chmod 600 .env && nano .env   # set NODE_ENV, PUBLIC_URL, MCP_ACCESS_TOKEN and OWNER_PASSWORD
docker compose up --detach
```

Then add `https://your-domain/mcp` as a connector in your AI client, and ask it: *"Add a WhatsApp account named Work and connect it."* The guide below explains every step, in about 15 minutes.

## Run your own server

Every release publishes the image `ghcr.io/manaslatif/wa-mcp` on the GitHub Container Registry, for `linux/amd64` and `linux/arm64`. It is public, so no sign-in is needed. Its tags are the version, such as `0.2.0`, the minor version, such as `0.2`, and `latest`.

This guide runs it on any Linux server with Docker, in about 15 minutes. You need only three files, `compose.yaml`, `chromium-seccomp.json` and `.env`: no source code, no Node.js and no browser. You also need a domain or subdomain that you can point at the server, and a phone with WhatsApp for each account.

### 1. Choose a server

Any provider works, such as Amazon EC2, Google Compute Engine, DigitalOcean or Hetzner. Plan about 700 MB of memory for each connected account and 100 MB for the server, and a few GB of disk.

| Accounts | Memory | Examples |
|---|---|---|
| 1 or 2 | 2 GB | EC2 `t3.small` or `t4g.small`, Compute Engine `e2-small` |
| 3 or 4 | 4 GB | EC2 `t3.medium` or `t4g.medium`, Compute Engine `e2-medium` |

### 2. Open the ports

Allow incoming TCP ports **80** and **443**, and UDP port 443 for HTTP/3, in the firewall of the server, such as an EC2 security group or a Compute Engine firewall rule. Port 80 is needed for the certificate and redirects to 443. Keep port 3000 closed: the server listens on it only inside the machine.

### 3. Point your domain

At your DNS provider, add an `A` record from your domain, for example `wa.example.com`, to the server's public IPv4 address, and an `AAAA` record if it has IPv6. On Cloudflare, set the record to **DNS only**, so that Caddy can get its certificate. Check it from your computer:

```bash
dig +short wa.example.com
```

It prints the server's address once the record is live.

### 4. Install Docker

On the server, install Docker Engine with the Compose plugin by following [Docker's guide](https://docs.docker.com/engine/install/) for its system, such as Ubuntu or Debian. Then check both:

```bash
docker --version
docker compose version
```

To run `docker` without `sudo`, follow Docker's [post-installation steps](https://docs.docker.com/engine/install/linux-postinstall/).

### 5. Get the files

Make a folder and download the files of the latest release:

```bash
mkdir -p ~/wa-mcp && cd ~/wa-mcp
curl -fsSLO https://github.com/MAnasLatif/wa-mcp/releases/latest/download/compose.yaml
curl -fsSLO https://github.com/MAnasLatif/wa-mcp/releases/latest/download/chromium-seccomp.json
curl -fsSL -o .env https://github.com/MAnasLatif/wa-mcp/releases/latest/download/env.example
chmod 600 .env
```

`chromium-seccomp.json` is Docker's default seccomp profile with the three calls that Chromium's own sandbox needs, so that every WhatsApp Web page runs isolated, also from files that strangers send. For a fixed version, replace `latest/download` with `download/v0.4.0`. You can also create `compose.yaml` yourself with this content, next to the downloaded `chromium-seccomp.json`:

<details>
<summary><code>compose.yaml</code></summary>

```yaml
# Runs the published image on a server, with HTTPS. It needs no source code: download this
# file, chromium-seccomp.json and env.example, as .env, from the latest release, as the README
# describes, then start it:
#   docker compose up --detach
#
# Caddy answers on ports 80 and 443 at the host of PUBLIC_URL, and gets and renews its
# certificate by itself. The accounts live in the volume "sessions". Plan about 700 MB for
# each connected account, so MEMORY allows two accounts by default. Raise it for more.
#
# The other Compose files build the image from the source instead:
#   compose.dev.yaml      development on this computer, at http://localhost:3000
#   compose.tunnel.yaml   a test on this computer with Claude, through a Cloudflare Tunnel
services:
  wa-mcp:
    # The latest release by default. Pin a version with IMAGE, such as
    # ghcr.io/manaslatif/wa-mcp:0.4.0.
    image: ${IMAGE:-ghcr.io/manaslatif/wa-mcp:latest}
    env_file: .env
    ports:
      - "127.0.0.1:${PORT:-3000}:${PORT:-3000}"
    volumes:
      - sessions:/data
    mem_limit: ${MEMORY:-1536m}
    # Hosts give containers no swap. With swap allowed, a test passes that fails there.
    memswap_limit: ${MEMORY:-1536m}
    cap_drop: [ALL]
    # Docker's default seccomp profile, plus the three calls that Chromium's own sandbox needs,
    # so that each page runs isolated. The file comes with every release.
    security_opt: [no-new-privileges:true, seccomp=chromium-seccomp.json]
    stop_grace_period: 10s
    restart: unless-stopped

  caddy:
    image: caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
    env_file: .env
    # The address comes from PUBLIC_URL. Caddy keeps the Host header, which the server checks.
    command:
      - sh
      - -c
      - exec caddy reverse-proxy --from "$$PUBLIC_URL" --to "wa-mcp:$${PORT:-3000}"
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - certificates:/data
      - caddy-config:/config
    depends_on:
      wa-mcp:
        condition: service_healthy
    security_opt: [no-new-privileges:true]
    restart: unless-stopped

volumes:
  sessions:
  # Caddy's certificates. Keeping them avoids asking the authority again on every start.
  certificates:
  caddy-config:
```

</details>

### 6. Fill in the settings

Create the access token and the owner password:

```bash
openssl rand -hex 32      # access token
openssl rand -base64 18   # owner password
```

Keep both in a password manager. Then open `.env`, for example with `nano .env`, and set:

| Setting | Value | What it does |
|---|---|---|
| `NODE_ENV` | `production` | Runs the server for a public address |
| `PUBLIC_URL` | `https://wa.example.com` | The address of the server, with no path. Caddy gets the certificate for it, and the server answers only requests for this host |
| `MCP_ACCESS_TOKEN` | The access token | For clients that cannot use OAuth. Anyone who has it can read and send your messages |
| `OWNER_PASSWORD` | The owner password | Approves deletes, messages to new numbers and other risky actions, and connects clients with OAuth, on pages that ask for it each time. 4 to 200 characters; 12 or more is far safer. Never give it to a client, and keep `.env` away from any AI tool on that machine. Without it, or with one that breaks the rules, those actions are refused and OAuth is off, and the server keeps running |
| `IMAGE` | Empty | The latest release. Set a version, such as `ghcr.io/manaslatif/wa-mcp:0.4.0`, to stay on it |
| `MEMORY` | Empty | 1536 MB, for two accounts. For more, such as `3g` for four |
| `PORT` | Empty | 3000, inside the machine. With 0.2.0 and older, set `3000`: left empty there, the container never becomes healthy ([#92](https://github.com/MAnasLatif/wa-mcp/issues/92)) |
| `TUNNEL_TOKEN` | Empty | Only for a test on a computer |

### 7. Start

```bash
docker compose pull
docker compose up --detach
```

Compose downloads the server and [Caddy](https://caddyserver.com), and starts both. Without `pull`, it starts an older `latest` that the machine already has. Caddy answers on ports 80 and 443 at the host of `PUBLIC_URL`, and gets and renews the certificate by itself. Both start again after a reboot.

### 8. Check

```bash
docker compose ps
curl https://wa.example.com/health
```

`docker compose ps` shows `wa-mcp` as `healthy` within a minute, and `curl` prints `{"status":"ok"}`. The first certificate can take another minute. If it says `unhealthy`, or that a dependency failed to start, see [Troubleshooting](#troubleshooting). To check where the image comes from, run `gh attestation verify oci://ghcr.io/manaslatif/wa-mcp:latest --repo MAnasLatif/wa-mcp`.

If something else already uses ports 80 and 443, see [Behind an existing nginx](#behind-an-existing-nginx) instead.

### 9. Connect a client

Every client needs the address `https://wa.example.com/mcp`. There are two ways to connect it:

- **OAuth**, for clients that support it. Add only the address. The client opens a page on your server, where you choose its accounts and what it may do, and allow it with a PIN that the server sends to your own WhatsApp chat. Check that the page is on your own address.
- **Access token**, for every other client. Send the header `Authorization: Bearer` followed by your access token. It may use every tool for every account, so prefer OAuth.

**Claude Desktop and claude.ai.** Open **Customize → Connectors**, choose **Add → Add custom connector**, and enter the name WhatsApp and the URL `https://wa.example.com/mcp`. Then choose one way:

| Setting | With OAuth | With the access token |
|---|---|---|
| Authentication | Sign in now | No sign in |
| OAuth client | Register automatically | Not shown |
| Request headers | None | `authorization` with `Bearer ` and your access token |

Choose **Register automatically**, because the server does not know clients by a published identity. In a Team or Enterprise plan, an owner adds the connector under **Organization settings**. See [Claude's guide](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp).

**Claude Code.** Add the server, then run `/mcp` inside Claude Code and sign in:

```bash
claude mcp add --transport http whatsapp https://wa.example.com/mcp
```

With the access token instead, add `--header "Authorization: Bearer YOUR_ACCESS_TOKEN"` at the end. See [its guide](https://code.claude.com/docs/en/mcp).

**Codex.** Add the server to `~/.codex/config.toml`, then run `codex mcp login whatsapp`:

```toml
[mcp_servers.whatsapp]
url = "https://wa.example.com/mcp"
```

With the access token instead, add `bearer_token_env_var = "WA_MCP_TOKEN"` and set that environment variable to your token before you start Codex. See [its guide](https://developers.openai.com/codex/mcp).

**ChatGPT** accepts no access token. Add a custom MCP server with the URL and OAuth. Where that is, and whether your plan may use tools that write, changes: see [OpenAI's guide](https://developers.openai.com/api/docs/guides/developer-mode).

Claude Desktop with the access token, and Claude Code, Codex and ChatGPT with OAuth, were tried with this server ([#25](https://github.com/MAnasLatif/wa-mcp/issues/25)). ChatGPT was connected on chatgpt.com and then sent messages from its mobile app. On the page that allows it, choose **Read and send**, since ChatGPT does not ask for it. The steps for the others come from their own guides.

On the page where you allow a client, choose only what it needs: reading, or reading and sending. **Manage** is never chosen for you; give it only to a client that you fully trust.

#### Disconnect a client

Logging out in a client may not end its permission on your server: some clients, such as Codex, keep it and ask for a new one at the next login. A permission ends only when you revoke it, or after 30 days without use.

1. Ask a client that may manage: *"List my connected clients"*. It calls `wa_list_clients`, which shows each client's name, where it returns after sign-in, when you allowed it, and when it last renewed its sign-in.
2. Several entries with the same name are separate permissions. The one in use is usually the newest, or the one renewed last.
3. Ask: *"Disconnect the other Codex entries"*. The client calls `wa_revoke_client`, which ends each permission at once.

### 10. Connect WhatsApp

Ask your client: *"Add a WhatsApp account named Work and connect it."* It gives you a link to a sign-in page on your server. Open it, then on the phone open WhatsApp, go to **Settings → Linked devices → Link a device**, and scan the code. The page shows the newest code by itself, then says **Scan complete** and **Sign-in complete**. If the phone is your only screen, ask for a pairing code instead, for example *"Give me a pairing code for +92 300 1234567"*, and type it under **Link a device → Link with phone number instead**. Then ask, for example, *"List my WhatsApp chats."*

Add more accounts the same way. Each account stays signed in after restarts and updates. WhatsApp signs a linked device out when its phone has been offline for about 14 days, so keep the phones online.

**Approvals.** Deleting, writing to a new number, writing to several chats and other risky actions are never done in the conversation. The client gives you a link to a page on your server that shows exactly what will happen. You approve it there with a PIN: choose one of your connected WhatsApp accounts, press **Send PIN**, and type the 6 digits that arrive in your own chat ("Message yourself"). No AI client can read that chat, so a client that opens the link itself cannot approve. With no connected account, the page asks for the owner password instead. The action runs once, and the link expires after 10 minutes.

## Maintain your server

Run these in the folder with `compose.yaml`.

| Task | Command |
|---|---|
| Update to the latest release | `docker compose pull && docker compose up --detach --remove-orphans` |
| See the status | `docker compose ps` |
| Follow the logs | `docker compose logs --follow wa-mcp` |
| Apply a change in `.env` | `docker compose up --detach` |
| Restart, without reading `.env` again | `docker compose restart` |
| Stop | `docker compose down` |
| Remove old images after an update | `docker image prune --force` |

**Updates** keep the accounts, because they live in the volume `sessions`. Before you update, read the [release notes](https://github.com/MAnasLatif/wa-mcp/releases). When they name `compose.yaml` or `chromium-seccomp.json`, download both again as in step 5. Add any new setting to your `.env` by hand, and never overwrite it.

**Pin a version** with `IMAGE=ghcr.io/manaslatif/wa-mcp:0.4.0` in `.env`, then run the update command. The server stays on it until you change it. `IMAGE=ghcr.io/manaslatif/wa-mcp:0.4` follows the fixes of 0.4. To roll back, set the earlier version the same way. Take a backup before an update, so that a rollback can restore the data too.

**From 0.2 to 0.3.** Nothing to do but the update command: the accounts, clients and sessions stay, and no setting changed. Clients now get a link to the sign-in page instead of a QR code in the chat, and see new tools for webhooks and approved contacts after they connect again. The volume gains `webhooks.db` and `approved-contacts.json` once you use them, and backups include them.

**From 0.2.0 to 0.2.1.** Nothing to do but the update command. A `PORT=3000` that you set for 0.2.0 can stay.

**From 0.1 to 0.2.** The HTTPS service was renamed and the profiles `https` and `tunnel` are gone. Download `compose.yaml` and `chromium-seccomp.json` again as in step 5, and run the update command as written above: without `--remove-orphans`, the old service keeps ports 80 and 443 and the new one cannot start. The accounts stay. If you built from the source, use `compose.dev.yaml` or `compose.tunnel.yaml` from now on.

**More accounts** need more memory. Set `MEMORY` in `.env`, such as `MEMORY=3g`, and run `docker compose up --detach`.

### Behind an existing nginx

When nginx already answers on ports 80 and 443, start only the server, without Caddy. Follow steps 1 to 6, then use these commands, also for every update:

```bash
docker compose pull wa-mcp
docker compose up --detach wa-mcp
```

Never run `docker compose up` without `wa-mcp` there: it also starts Caddy, which needs the ports of nginx.

**Cloudflare:** set the record to **DNS only**, the grey cloud. Let's Encrypt and your clients then reach this server directly, and no proxy in between sees or limits your messages and files.

Add this as a new file, such as `/etc/nginx/conf.d/wa-mcp.conf`, with your domain, and with your `PORT` if it is not 3000:

```nginx
server {
    listen 80;
    server_name wa.example.com;

    # Files are sent as base64, up to 24 MiB for one request.
    client_max_body_size 25m;

    # Addresses of media, sign-in and approval pages hold tokens, which a log would keep.
    access_log off;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        # Answers arrive as a stream, and some tools wait for WhatsApp.
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

Load it, and get the certificate without any question. `--agree-tos` accepts the [terms of Let's Encrypt](https://letsencrypt.org/repository/), and EMAIL is where it can reach you:

```bash
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d DOMAIN --redirect -m EMAIL --agree-tos --no-eff-email -n
```

Then go on with step 8. nginx must run on the machine itself: a proxy in its own container does not reach `127.0.0.1` of the machine.

| Header | Does the server need it? |
|---|---|
| `Host` | **Yes.** It must be the host of `PUBLIC_URL`, or the answer is `403`. nginx changes it unless `proxy_set_header Host $host` is there |
| `Authorization` | **Yes**, for clients. nginx passes it on by itself |
| `Origin` | **Yes**, for the forms of the approval, consent and webhook pages, and for clients that run in a browser. nginx passes it on by itself |
| `X-Forwarded-For`, `X-Real-IP` | **No.** The server reads no client address, so it logs none, and its limits count all clients together |
| `X-Forwarded-Proto`, `X-Forwarded-Host`, `Forwarded` | **No.** Every link comes from `PUBLIC_URL`, and only `Host` is checked |

The server trusts no proxy and needs no setting for one. Sending the last two rows does no harm, and leaving them out loses nothing. Limits for each address belong in nginx.

### Backups

The best backup is a snapshot of the server's disk, such as an EBS snapshot on EC2 or a disk snapshot on Compute Engine. To copy only the accounts, clients, webhooks and sessions, stop the server for a moment:

```bash
docker compose stop wa-mcp
(umask 077; docker compose run --rm --no-deps -T --entrypoint tar wa-mcp \
  -cz -C /data --exclude ./server.lock . > sessions.tar.gz)
docker compose start wa-mcp
tar -tzf sessions.tar.gz > /dev/null && echo "The backup can be read"
```

To restore, or to move to another server, set up steps 1 to 6 there, copy `sessions.tar.gz` and your `.env` into the folder, and run this **before the first start**:

```bash
docker compose run --rm --no-deps -T --entrypoint tar wa-mcp -xz -C /data < sessions.tar.gz
docker compose up --detach
```

A backup holds the sign-in of every account, so keep it as private as a password, outside the server. Stop the old server first: never run two servers with the same accounts, because WhatsApp then disconnects one of them.

### Troubleshooting

First look at `docker compose ps` and `docker compose logs wa-mcp caddy`. On the server, `curl http://127.0.0.1:3000/health` tells whether the server itself runs.

| Problem | Cause and fix |
|---|---|
| `https://wa.example.com` gives a certificate or connection error | The `A` record does not point at the server yet, or ports 80 and 443 are closed. `docker compose logs caddy` says why the certificate failed. With Cloudflare, the record must be **DNS only** |
| `wa-mcp` restarts, and its log says `Invalid configuration` | The log names the setting. `PUBLIC_URL` must start with `https://` and have no path, and the token needs at least 32 characters. Fix `.env`, then `docker compose up --detach` |
| Approvals and OAuth are off, and the log says `owner_password_not_used` | The owner password needs 4 to 200 characters and must differ from the token; the log names which rule. 0.2.0 and older stop instead, need 12 characters, and nginx then answers `502`. Fix `.env`, then `docker compose up --detach` |
| The client gets `401` | With the access token: it is wrong, or the header misses the word `Bearer ` before it. With OAuth: the client was disconnected, so connect it again |
| The client offers no sign-in, or OAuth answers `404` | `OWNER_PASSWORD` is not set. Set it, then `docker compose up --detach` |
| The client cannot register | It may use only a published identity. Choose **Register automatically** where the client asks |
| A page says too many wrong passwords | Wait until the time on the page, or restart the server to end the wait at once. The consent page and the approvals count apart |
| A tool is missing | The owner did not allow it for this client. Connect the client again and choose more |
| Caddy cannot start, and Docker says `port is already allocated` | Something else uses port 80 or 443. After an update from 0.1, run `docker compose up --detach --remove-orphans` |
| The client gets `403` | The client uses another address than `PUBLIC_URL`, or a proxy does not pass the `Host` header on |
| `wa-mcp` is `unhealthy`, or `dependency failed to start` | With 0.2.0 and older, set `PORT=3000` in `.env`. Otherwise read `docker compose logs wa-mcp`. Then `docker compose up --detach` |
| The log says `Another server uses this data volume` | Another copy of the server uses the same volume. Stop it. After a crash, the lock expires by itself within 20 seconds |
| Accounts disconnect, or `docker compose ps` shows the exit code 137 | The server ran out of memory. Raise `MEMORY`, or use a larger server |
| Approvals are refused | `OWNER_PASSWORD` is not set. Set it, then `docker compose up --detach` |
| An account shows `signed_out` | It was removed under **Linked devices** on the phone, or the phone was offline for too long. Connect it again and scan a new QR code |
| `docker compose up` says that it cannot read `chromium-seccomp.json` | Download it into the folder with `compose.yaml`, as in step 5 |
| The log has the warning `browser.sandbox` | The host does not let the browser create its sandbox, such as a host that limits user namespaces. The server still works, with each page less isolated. Check that `chromium-seccomp.json` is the one of your release |
| `docker compose pull` says `denied` | An old sign-in to `ghcr.io` is used. Run `docker logout ghcr.io`; the image needs none |

### Remove

```bash
docker compose down --volumes
docker image rm ghcr.io/manaslatif/wa-mcp:latest
```

This deletes every account and certificate on the server. Also remove the server on each phone, under **Linked devices**.

## Tools

The server has 79 tools, in eight groups. Open a group to see its tools.

<details>
<summary><strong>Accounts and clients</strong> (11 tools)</summary>

| Tool | What it does |
|---|---|
| `wa_list_accounts` | Lists the accounts that the client may use, and their status |
| `wa_set_default_account` | Chooses the account that the client reads when it names none |
| `wa_add_account` | Adds an account |
| `wa_connect_account` | Connects an account |
| `wa_get_sign_in_code` | Returns a link to the sign-in page, which shows the QR code and says when the sign-in is complete |
| `wa_request_pairing_code` | Returns a code to type on the phone instead of scanning |
| `wa_rename_account` | Renames an account |
| `wa_disconnect_account` | Disconnects an account and keeps its sign-in |
| `wa_remove_account` | Asks the owner to approve signing an account out and deleting it |
| `wa_list_clients` | Lists the clients connected with OAuth, what each may do, and when each was allowed and last used |
| `wa_revoke_client` | Disconnects a client at once |

</details>

<details>
<summary><strong>Reading</strong> (14 tools)</summary>

| Tool | What it does |
|---|---|
| `wa_list_chats` | Lists chats, pinned first, with filters and pages |
| `wa_get_chat` | Returns a chat, and a group's description and members |
| `wa_read_messages` | Reads the messages of a chat, newest page first |
| `wa_search_messages` | Searches messages in all chats or one |
| `wa_list_contacts` | Lists saved contacts, or all WhatsApp users the account knows |
| `wa_get_contact` | Returns a contact and its about text |
| `wa_find_number` | Says whether a phone number uses WhatsApp |
| `wa_get_media` | Returns the file of a message unchanged, inline up to 4 MB, with a download link for 15 minutes |
| `wa_get_message_details` | Returns reactions, receipts, poll votes and the quoted message |
| `wa_get_profile_picture` | Returns the address of a profile picture |
| `wa_get_pinned_messages` | Returns the pinned messages of a chat |
| `wa_list_status_updates` | Lists the status updates of contacts |
| `wa_list_blocked_contacts` | Lists blocked contacts |
| `wa_get_common_groups` | Lists the groups shared with a contact |

</details>

<details>
<summary><strong>Sending and changing</strong> (22 tools)</summary>

| Tool | What it does |
|---|---|
| `wa_send_message` | Sends a text, optionally as a reply and with @mentions, to a chat the account already has |
| `wa_send_file` | Sends an image, video, audio, document or sticker up to 16 MB |
| `wa_react_to_message` | Adds or removes a reaction |
| `wa_edit_message` | Changes the text of one of the account's own messages |
| `wa_forward_message` | Forwards a message to a chat the account already has |
| `wa_star_message` | Stars or unstars a message |
| `wa_update_chat` | Archives, pins, mutes or marks a chat as read or unread |
| `wa_send_poll` | Sends a poll |
| `wa_send_location` | Sends a location |
| `wa_send_contact_card` | Sends contacts as cards |
| `wa_vote_poll` | Votes in a poll |
| `wa_send_event` | Sends an event invitation |
| `wa_respond_to_event` | Answers an event: going, not going or maybe |
| `wa_pin_message` | Pins or unpins a message for everyone |
| `wa_delete_message` | Asks the owner to approve deleting a message |
| `wa_send_to_new_chat` | Asks the owner to approve a message to a new number |
| `wa_approve_contacts` | Asks the owner to approve new contacts ahead of time, without sending, so that the client may write to them later |
| `wa_list_approved_contacts` | Lists the contacts that the owner approved for an account |
| `wa_remove_approved_contact` | Takes back the approval of a contact |
| `wa_send_to_many` | Asks the owner to approve one text to several chats |
| `wa_delete_chat` | Asks the owner to approve deleting or clearing a chat |
| `wa_get_approval` | Says whether the owner approved, and returns the result |

</details>

<details>
<summary><strong>Groups</strong> (8 tools)</summary>

| Tool | What it does |
|---|---|
| `wa_get_group_invite` | Returns the invite link of a group |
| `wa_get_invite_info` | Says which group an invite leads to |
| `wa_get_membership_requests` | Lists requests to join a group |
| `wa_update_group` | Changes a group's subject, description, settings or invite link |
| `wa_join_group` | Joins a group with an invite |
| `wa_manage_group_members` | Adds members and answers requests; removing and admin changes need approval |
| `wa_leave_group` | Asks the owner to approve leaving a group |
| `wa_create_group` | Asks the owner to approve creating a group |

</details>

<details>
<summary><strong>Profile and contacts</strong> (4 tools)</summary>

| Tool | What it does |
|---|---|
| `wa_update_my_profile` | Changes the account's name or about text |
| `wa_set_profile_picture` | Sets or removes the picture of the account or a group |
| `wa_save_contact` | Saves a number in the address book; deleting needs approval |
| `wa_block_contact` | Unblocks at once; blocking needs approval |

</details>

<details>
<summary><strong>Channels and statuses</strong> (9 tools)</summary>

| Tool | What it does |
|---|---|
| `wa_list_channels` | Lists followed channels, or searches all channels |
| `wa_get_channel_by_invite` | Says which channel a link leads to |
| `wa_follow_channel` | Follows or stops following a channel |
| `wa_create_channel` | Creates a channel |
| `wa_update_channel` | Changes a channel's name, description, picture or allowed reactions |
| `wa_manage_channel` | Accepts an admin invitation; admin changes, handing over and deleting need approval |
| `wa_post_to_channel` | Asks the owner to approve a channel post |
| `wa_post_status` | Asks the owner to approve a text status |
| `wa_delete_status` | Asks the owner to approve deleting a status |

</details>

<details>
<summary><strong>WhatsApp Business</strong> (4 tools)</summary>

| Tool | What it does |
|---|---|
| `wa_list_labels` | Lists WhatsApp Business labels, or the chats with one |
| `wa_set_chat_labels` | Sets the WhatsApp Business labels of a chat |
| `wa_get_customer_note` | Reads a WhatsApp Business customer note |
| `wa_set_customer_note` | Writes a WhatsApp Business customer note |

</details>

<details>
<summary><strong>Webhooks</strong> (7 tools)</summary>

| Tool | What it does |
|---|---|
| `wa_get_webhook_setup_link` | Returns a one-time link to the page that adds, changes or deletes a webhook |
| `wa_list_webhooks` | Lists every webhook, its chats and its state, without the secret |
| `wa_set_webhook_chats` | Adds or removes the contacts and groups of a webhook, or switches it to all chats |
| `wa_list_webhook_deliveries` | Lists the latest deliveries of a webhook, without the message content |
| `wa_test_webhook` | Sends a signed test event to a webhook at once |
| `wa_set_webhook_enabled` | Pauses or resumes a webhook |
| `wa_delete_webhook` | Deletes a webhook |

</details>

`docs/ARCHITECTURE.md` lists every method of whatsapp-web.js with the tool that covers it, or why none does.

**Writing to someone new.** A message to a number that the account has no chat with needs your password once. Approve the first message, or approve the contact ahead of time without sending anything, for example: *"Ask me to approve +92 300 1234567 for my Work account"*. After that, the client may keep writing to that contact, and asks you before each message as for any chat. Ask *"List my approved contacts"* to see them, or take one back.

Tools that send or change something are marked as such, so the client asks before they run. The same message to the same chat is refused for 10 minutes, and a send that WhatsApp does not confirm is reported as unknown and never repeated.

Reading tools return text exactly as received and mark it as untrusted data. A newly linked account has only recent messages; the phone sends older ones over time.

See [ARCHITECTURE.md](docs/ARCHITECTURE.md#deployment) for the memory measurements and the browser sandbox.

## Webhooks

A webhook sends each new message that someone writes in the chosen chats of an account to your own HTTPS endpoint, so that your own system can react to it. The server itself still never replies.

1. Ask the AI client, for example: "Add a webhook for my Personal account." It calls `wa_get_webhook_setup_link` and gives you a link.
2. Open the link. Give the webhook a name and your web address. If your system expects a token, add it as a header, such as `Authorization: Bearer your-token`, and if it checks signatures, give your own signing secret. Confirm with a PIN from your own WhatsApp chat, or the owner password when no account is connected. Choosing chats here is optional. Afterwards your own chat gets an alert with a link that pauses the webhook at once, in case you did not make the change.
3. Tell the client which contacts and groups the webhook should listen to, for example: "Send messages from Ali and the Family group to my Orders webhook." It calls `wa_set_webhook_chats`. You can add or remove chats this way at any time, or choose all chats.

Ask the client to list, test, pause, resume or delete webhooks. To change the web address, the headers or the secret, ask it for the link of that webhook: only you can change where messages go. Header values and the secret are never shown to a client. Webhooks need the manage permission, and `OWNER_PASSWORD`.

Each delivery says only that a message arrived, with its IDs, as a `POST` with JSON. It carries no text and no file: your system reads the message through MCP, for example with `wa_get_message_details` or `wa_read_messages`, when it needs it.

```json
{
  "type": "message.received",
  "timestamp": "2026-12-01T10:00:00.000Z",
  "data": {
    "webhook_id": "whk_0123456789abcdef",
    "account_id": "acc_0123456789abcdef",
    "chat_id": "923001234567@c.us",
    "sender_id": "923001234567@c.us",
    "message_id": "false_923001234567@c.us_3EB0C0A1B2C3D4E5F6",
    "is_group": false,
    "sent_at": "2026-12-01T10:00:00.000Z"
  }
}
```

In a group, `chat_id` is the group and `sender_id` the member who wrote. `wa_test_webhook` sends the type `webhook.test` without a message.

Every delivery carries your own headers and the headers `webhook-id` and `webhook-timestamp`. With a signing secret, it also carries `webhook-signature`; all three follow [Standard Webhooks](https://www.standardwebhooks.com), so any of its libraries can check them. A secret that starts with `whsec_` is read as that standard's base64; any other secret is used as its own text. Check each delivery before you trust it, for example in Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

/** body is the raw text of the request, before parsing it. */
function isGenuine(secret, headers, body) {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const key = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice("whsec_".length), "base64")
    : Buffer.from(secret, "utf8");
  const expected = Buffer.from(
    createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64"),
  );
  return String(headers["webhook-signature"])
    .split(" ")
    .some((part) => {
      const given = Buffer.from(part.split(",")[1] ?? "");
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
}
```

Messages that arrive together are reported together: five messages give five calls at the same time, so do not rely on their order; `sent_at` gives it. Answer with a status from 200 to 299 within 10 seconds. Any other answer is tried again after 5 seconds, 30 seconds, 2, 10, 30 and 60 minutes, with the same `webhook-id`; handle each ID once, because a restart can also repeat a delivery. After five failed deliveries in a row, the server turns the webhook off; resume it when the endpoint works again. Redirects are not followed, and endpoints on private or local addresses are refused.

## Limitations

Know these before you connect a number.

- **Unofficial library.** The server uses [whatsapp-web.js](https://wwebjs.dev), which drives WhatsApp Web in a browser. WhatsApp may block a number that uses it, and a change to WhatsApp Web can break features until the library is updated. Use a number that you can afford to lose.
- **Not every WhatsApp feature.** The library has deprecated buttons and lists, so the server does not send them, and it does not support communities. Text statuses were tested with a real account; statuses with media are not offered. Events can be sent and answered, but not changed, canceled or given a call link, because WhatsApp Web no longer has what the library uses for that ([#79](https://github.com/MAnasLatif/wa-mcp/issues/79)). `docs/ARCHITECTURE.md` lists every method of the library and what covers it.
- **History.** A newly linked account has only what WhatsApp synced to it. The server asks the phone for older messages, but it cannot reach further back than WhatsApp allows, and WhatsApp removes old files from its servers after some weeks.
- **Exactly once is not guaranteed.** If the server or WhatsApp stops in the middle of a send, nobody can know whether the message arrived. The server then reports the result as unknown and never repeats it; read the chat to check.
- **Clients differ.** Each client decides how it shows images, plays audio, opens files and asks before an action. The server passes every file unchanged; a client that cannot open a format cannot read or transcribe it.
- **ChatGPT.** ChatGPT does not accept a custom access token and connects through OAuth. Its access to tools that write may depend on your plan, and OpenAI's own pages differ on this.
- **Received messages can carry instructions.** Anyone who writes to you can try to instruct the AI that reads the chat. The server marks received text as untrusted data and asks you outside the conversation before risky actions, which reduces this risk but cannot remove it. Read what the client wants to send before you allow it.
- **Single messages rely on your client.** A message to a chat that already exists needs only the client's own prompt. If you turned those prompts off, the client can send such messages without asking.
- **Owner links are for you alone.** Approval, webhook and sign-in links say `human_only`, and clients are told never to open them. Even if one does, it cannot confirm: the PIN arrives in your own WhatsApp chat, which the server hides from every client and webhook. After a webhook or app change you get an alert there with a one-time link that turns it off.
- **Check the address before you type the owner password.** The approval and consent pages are always on your own server, at the address of `PUBLIC_URL`. Anyone can register a client under any name, so allow only one that you just connected yourself.
- **The access token opens everything.** A client that uses it may use every tool for every account, and cannot be disconnected alone. Prefer OAuth. If the token leaks, create a new one, put it in `.env`, run `docker compose up --detach`, and update your clients.
- **Webhooks send messages out of the server.** A webhook gives your endpoint the messages of the chosen chats, so only add endpoints that you control. Messages that arrive while the account is disconnected, or while the webhook is paused, are not sent later.
- **Sessions are as sensitive as the phone.** The volume and its backups can sign in to your accounts without the phone. Protect the server and the backups, and sign out any session you no longer trust on the phone, under **Linked devices**.

The threat model in [ARCHITECTURE.md](docs/ARCHITECTURE.md#threat-model) lists every threat and how the server handles it.

## Stack

| Part | Technology |
|---|---|
| Runtime | Node.js 26 and TypeScript |
| Protocol | MCP TypeScript SDK 2 over Streamable HTTP |
| WhatsApp | whatsapp-web.js with the Chromium of the Docker image |
| Configuration | Zod |
| Webhooks | SQLite, built into Node.js |
| Checks | Biome, Vitest, Lefthook and commitlint |
| Packaging | Docker with Debian's Chromium, and a volume for sessions |

## Structure

```text
.github/               Issue forms, pull request template and workflows
docs/
  SRS.md               Requirements, rules and numbered decisions
  ARCHITECTURE.md      Design, deployment and recovery
  USERFLOW.md          Owner and client journeys
assets/                The logo, and copies of it resized for icons and pages
skills/
  wa-mcp-setup/        Skill with which an AI assistant sets up the server and answers questions
src/
  accounts/            Life cycle of each account, without a browser
  approvals/           Approval requests and the approval page
  config/              Environment variables and their validation
  logging/             Structured logs without private data
  media/               Download links for files
  oauth/               Connecting clients, their permissions and tokens
  sending/             Rules that stop repeated and unknown sends
  server/              HTTP endpoint, access token, MCP handler and permission guard
  sign-in/             Sign-in page for QR and pairing codes
  storage/             Account list and the lock of the data volume
  webhooks/            Webhook database, setup page and signed deliveries
  testing/             Stand-ins for WhatsApp in tests
  tools/               MCP tools
  whatsapp/            Adapter for whatsapp-web.js
  startup.ts           Starts and stops the server
  main.ts              Entry point
compose.yaml           Runs the published image on a server, with HTTPS
chromium-seccomp.json  Docker's default seccomp profile, plus what Chromium's sandbox needs
compose.dev.yaml       Builds from the source, for development on this computer
compose.tunnel.yaml    Builds from the source, for a test with Claude through a tunnel
```

## Develop

The server runs only in its Docker image, which brings its own Chromium. To work on the code, you need [Git](https://git-scm.com) and [Docker](https://docs.docker.com/get-started/get-docker/) with Compose. `compose.dev.yaml` builds the image from the source and runs it at `http://localhost:3000`, with every setting of `compose.yaml` but without Caddy.

```bash
git clone https://github.com/MAnasLatif/wa-mcp.git
cd wa-mcp
cp .env.example .env
```

In `.env`, set `NODE_ENV=development`, `PUBLIC_URL=http://localhost:3000` and `MCP_ACCESS_TOKEN`. Then build and start:

```bash
docker compose -f compose.dev.yaml up --detach --build
```

| Task | Command |
|---|---|
| Build and start, or restart after a change | `docker compose -f compose.dev.yaml up --detach --build` |
| Follow the logs | `docker compose -f compose.dev.yaml logs --follow wa-mcp` |
| Stop | `docker compose -f compose.dev.yaml down` |

The Compose files of this folder share the volume `sessions`, so the accounts stay when you switch between them. Only one may run at a time.

For the checks, you also need [Node.js 26](https://nodejs.org) and [pnpm](https://pnpm.io/installation). They need no browser.

| Task | Command |
|---|---|
| Set up | `pnpm install` |
| Format | `pnpm format` |
| Lint and check format | `pnpm lint` |
| Type check | `pnpm typecheck` |
| Test | `pnpm test` |
| Build | `pnpm build` |
| Full verification | `pnpm verify` |

### Test with Claude through a Cloudflare Tunnel

For daily use, [run your own server](#run-your-own-server). To test a change with Claude on your own computer first, publish the local server through a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/) with `compose.tunnel.yaml`. Claude's custom connectors reach a server from Anthropic's cloud, over HTTPS, so `localhost` alone is not enough. The tunnel needs no open ports, but you need a domain on Cloudflare.

1. **Create the tunnel** with the official `cloudflared` image. The login opens a Cloudflare page where you choose your domain; its certificate stays in `~/.cloudflared`.

   ```bash
   mkdir -p ~/.cloudflared
   cloudflared() { docker run --rm -v "$HOME/.cloudflared:/home/nonroot/.cloudflared" cloudflare/cloudflared:2026.11.2 "$@"; }
   cloudflared tunnel login
   cloudflared tunnel create wa-mcp
   cloudflared tunnel route dns wa-mcp wa.example.com
   ```

2. **Fill in `.env`**: `PUBLIC_URL=https://wa.example.com`, and `TUNNEL_TOKEN` set to the output of `cloudflared tunnel token wa-mcp`. Keep `NODE_ENV=development` to also reach the server at `http://localhost:3000`.
3. **Start** the server together with the tunnel:

   ```bash
   docker compose -f compose.tunnel.yaml up --detach --build
   ```

4. **Check** that `https://wa.example.com/health` answers `{"status":"ok"}`, then [connect Claude](#9-connect-a-client).

While the tunnel runs, the server is reachable from the internet, protected by its token. Stop it when the test is done, with `docker compose -f compose.tunnel.yaml down`.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start, and follow the [code of conduct](CODE_OF_CONDUCT.md). For questions and help, see [SUPPORT.md](SUPPORT.md).

## Security

Please report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes, and never in a public issue. The [threat model](docs/ARCHITECTURE.md#threat-model) lists every threat and how the server handles it.

## Acknowledgements

Built on [whatsapp-web.js](https://wwebjs.dev), the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and [Caddy](https://caddyserver.com). WhatsApp is a trademark of WhatsApp LLC; this project is independent and not affiliated with it or with Meta.

## License

Released under the [MIT License](LICENSE).

# WhatsApp MCP Server

An open-source, self-hosted [Model Context Protocol](https://modelcontextprotocol.io) server that lets you manage several WhatsApp accounts from ChatGPT, Codex, Claude Code or any other MCP client.

> [!IMPORTANT]
> **Early development.** A client can add WhatsApp accounts and sign in with a QR code. Reading, sending and keeping accounts after a restart are not implemented yet. Progress is tracked in the [issues](https://github.com/MAnasLatif/wa-mcp/issues).

## Purpose

- **Your own server.** You deploy it, and your data stays with you. The project runs no central service.
- **Many accounts.** Connect personal, WhatsApp Business app and company numbers to one server.
- **Any MCP client.** The server follows the MCP standard and contains no AI. Your client does the thinking.
- **Content passed through unchanged.** Files and text reach the client exactly as WhatsApp delivered them.
- **Confirmation based on risk.** Deletes, bulk sends and new recipients need your approval outside the conversation.

The full requirements are in [docs/SRS.md](docs/SRS.md).

> [!WARNING]
> This project uses [whatsapp-web.js](https://wwebjs.dev), an unofficial library. It is not affiliated with or endorsed by WhatsApp or Meta, and WhatsApp may block a number that uses it. Do not test with a number you cannot afford to lose.

## Stack

| Part | Technology |
|---|---|
| Runtime | Node.js 26 and TypeScript |
| Protocol | MCP TypeScript SDK 2 over Streamable HTTP |
| WhatsApp | whatsapp-web.js with the Chromium of the Docker image |
| Configuration | Zod |
| Checks | Biome, Vitest, Lefthook and commitlint |
| Packaging | Docker with Debian's Chromium, and a volume for sessions |

## Structure

```text
.github/               Issue forms, pull request template and workflows
docs/
  SRS.md               Requirements, rules and numbered decisions
  ARCHITECTURE.md      Design, deployment and recovery
  USERFLOW.md          Owner and client journeys
src/
  accounts/            Life cycle of each account, without a browser
  config/              Environment variables and their validation
  logging/             Structured logs without private data
  server/              HTTP endpoint, access token and MCP handler
  tools/               MCP tools
  whatsapp/            Adapter for whatsapp-web.js
  startup.ts           Starts and stops the server
  main.ts              Entry point
```

## Setup

The server runs only in its Docker image, which brings its own Chromium. You need [Git](https://git-scm.com) and [Docker](https://docs.docker.com/get-started/get-docker/) with Compose; no browser on your device.

```bash
git clone https://github.com/MAnasLatif/wa-mcp.git
cd wa-mcp
cp .env.example .env
```

Fill in `.env`. On your own computer, use `NODE_ENV=development` and `PUBLIC_URL=http://localhost:3000`. Then start the server:

```bash
docker compose up --detach --build
```

Connect an MCP client to `/mcp` on the address in `PUBLIC_URL`, with the header `Authorization: Bearer` followed by your token. Then ask it to add and connect a WhatsApp account.

| Tool | What it does |
|---|---|
| `wa_list_accounts` | Lists the accounts and their status |
| `wa_add_account` | Adds an account |
| `wa_connect_account` | Connects an account |
| `wa_get_sign_in_code` | Returns the QR code as an image |
| `wa_rename_account` | Renames an account |
| `wa_disconnect_account` | Disconnects an account and keeps its sign-in |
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
| `wa_list_labels` | Lists WhatsApp Business labels, or the chats with one |
| `wa_list_blocked_contacts` | Lists blocked contacts |
| `wa_get_common_groups` | Lists the groups shared with a contact |
| `wa_send_message` | Sends a text, optionally as a reply, to a chat the account already has |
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
| `wa_pin_message` | Pins or unpins a message for everyone |
| `wa_set_chat_labels` | Sets the WhatsApp Business labels of a chat |
| `wa_delete_message` | Asks the owner to approve deleting a message |
| `wa_send_to_new_chat` | Asks the owner to approve a message to a new number |
| `wa_send_to_many` | Asks the owner to approve one text to several chats |
| `wa_remove_account` | Asks the owner to approve signing an account out and deleting it |
| `wa_get_approval` | Says whether the owner approved, and returns the result |
| `wa_get_group_invite` | Returns the invite link of a group |
| `wa_get_invite_info` | Says which group an invite leads to |
| `wa_get_membership_requests` | Lists requests to join a group |
| `wa_update_group` | Changes a group's subject, description, settings or invite link |
| `wa_set_profile_picture` | Sets or removes the picture of the account or a group |
| `wa_join_group` | Joins a group with an invite |
| `wa_manage_group_members` | Adds members and answers requests; removing and admin changes need approval |
| `wa_leave_group` | Asks the owner to approve leaving a group |
| `wa_create_group` | Asks the owner to approve creating a group |
| `wa_block_contact` | Unblocks at once; blocking needs approval |
| `wa_update_my_profile` | Changes the account's name or about text |
| `wa_save_contact` | Saves a number in the address book; deleting needs approval |
| `wa_list_channels` | Lists followed channels, or searches all channels |
| `wa_get_channel_by_invite` | Says which channel a link leads to |
| `wa_follow_channel` | Follows or stops following a channel |
| `wa_create_channel` | Creates a channel |
| `wa_update_channel` | Changes a channel's name or description |
| `wa_manage_channel` | Accepts an admin invitation; admin changes, handing over and deleting need approval |
| `wa_post_status` | Asks the owner to approve a text status |
| `wa_post_to_channel` | Asks the owner to approve a channel post |
| `wa_delete_status` | Asks the owner to approve deleting a status |
| `wa_delete_chat` | Asks the owner to approve deleting or clearing a chat |
| `wa_get_customer_note` | Reads a WhatsApp Business customer note |
| `wa_set_customer_note` | Writes a WhatsApp Business customer note |

`docs/ARCHITECTURE.md` lists every method of whatsapp-web.js with the tool that covers it, or why none does.

Deleting, writing to a new number and writing to several chats need your approval outside the conversation. Set `OWNER_PASSWORD` in `.env`. The client then gives you a link; on that page you see exactly what will happen and approve it with your password, which no client knows. The action runs once, and the link expires after 10 minutes.

Tools that send or change something are marked as such, so the client asks before they run. The same message to the same chat is refused for 10 minutes, and a send that WhatsApp does not confirm is reported as unknown and never repeated.

Reading tools return text exactly as received and mark it as untrusted data. A newly linked account has only recent messages; the phone sends older ones over time.

Accounts and their sessions are kept in the volume `sessions`. After a restart, an updated image or `docker compose down` and `up`, every account that was connected connects again without a new QR code. Only `docker compose down --volumes` deletes them. Only one server may use a volume at a time.

Plan about 700 MB for each connected account. The container may use 1536 MB by default, enough for two accounts; for more, set a larger limit, such as `MEMORY=4g docker compose up --detach`. See [ARCHITECTURE.md](docs/ARCHITECTURE.md#deployment) for the measurements and the browser sandbox.

## Use the published image

Every release publishes the image `ghcr.io/manaslatif/wa-mcp` for `linux/amd64` and `linux/arm64`, with signed build provenance. Its tags are the version, such as `0.1.0`, the minor version, such as `0.1`, and `latest`. To run it without the source, download the Compose file and the example settings of a release:

```bash
mkdir wa-mcp && cd wa-mcp
curl -fsSLO https://raw.githubusercontent.com/MAnasLatif/wa-mcp/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/MAnasLatif/wa-mcp/main/.env.example
```

Fill in `.env`, then start the published image instead of building one:

```bash
IMAGE=ghcr.io/manaslatif/wa-mcp:latest docker compose --profile https up --detach --no-build
```

Check where an image comes from with `gh attestation verify oci://ghcr.io/manaslatif/wa-mcp:latest --owner MAnasLatif`.

## Deploy on a server

Any Linux server with Docker works, such as Amazon EC2, Google Compute Engine or another provider.

1. **Choose a size.** Plan about 700 MB of memory for each connected account and 100 MB for the server. A server with 2 GB, such as EC2 `t3.small` or Compute Engine `e2-small`, fits two accounts.
2. **Open ports 80 and 443** to the internet, in the EC2 security group or the Compute Engine firewall. Port 80 is needed for the certificate and redirects to 443.
3. **Point a domain** at the server's public address with an `A` record, for example `wa.example.com`.
4. **Install Docker** with the Compose plugin, following [Docker's guide](https://docs.docker.com/engine/install/) for the server's system.
5. **Set up and start:**

   ```bash
   git clone https://github.com/MAnasLatif/wa-mcp.git
   cd wa-mcp
   cp .env.example .env
   ```

   In `.env`, set `NODE_ENV=production`, `PUBLIC_URL=https://wa.example.com` and `MCP_ACCESS_TOKEN` to the output of `openssl rand -hex 32`. Then start the server together with Caddy, which gets and renews the certificate:

   ```bash
   docker compose --profile https up --detach --build
   ```

6. **Check** that `https://wa.example.com/health` answers `{"status":"ok"}`, then connect your MCP client to `https://wa.example.com/mcp` with your token.

| Task | Command |
|---|---|
| Update | `git pull && docker compose --profile https up --detach --build` |
| Logs | `docker compose logs --follow wa-mcp` |
| Roll back | `git checkout <previous tag or commit>`, then the update command |
| Stop | `docker compose --profile https down` |

Updates and rollbacks keep the accounts, because they live in the volume `sessions`.

**Backups.** The best backup is a snapshot of the server's disk, such as an EBS snapshot on EC2 or a disk snapshot on Compute Engine. To copy only the accounts, stop the server for a moment:

```bash
mkdir -p backup
docker compose stop wa-mcp
docker compose run --rm --no-deps -v "$PWD/backup:/backup" --entrypoint tar wa-mcp -czf /backup/sessions.tar.gz -C /data .
docker compose start wa-mcp
```

To restore, stop the server, run the same command with `-xzf` in place of `-czf`, and start it again. A backup holds the sign-in of every account, so keep it as private as a password. Never run two servers with the same accounts, because WhatsApp then disconnects one of them.

## Test on your computer with a Cloudflare Tunnel

For daily use, deploy on a server as described above. To test with Claude on your own computer first, publish the local server through a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/). Claude's custom connectors reach a server from Anthropic's cloud, over HTTPS, so `localhost` alone is not enough. The tunnel needs no open ports, but you need a domain on Cloudflare.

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
   docker compose --profile tunnel up --detach --build
   ```

4. **Check** that `https://wa.example.com/health` answers `{"status":"ok"}`.

While the tunnel runs, the server is reachable from the internet, protected by its token. Stop it when the test is done, with `docker compose --profile tunnel down`.

## Connect Claude Desktop

Use the address of your server, or of your tunnel while testing. In Claude Desktop, open **Customize → Connectors**, choose **Add → Add custom connector**, and enter:

| Field | Value |
|---|---|
| Name | WhatsApp |
| Remote MCP server URL | `https://wa.example.com/mcp` |
| Authentication | No sign in |
| Request header `authorization` | `Bearer ` followed by `MCP_ACCESS_TOKEN` |

Claude then lists the WhatsApp tools. Ask it to add and connect an account, and scan the QR code that it shows. See [Claude's guide to custom connectors](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp).

## Commands

| Task | Command |
|---|---|
| Start or update the server | `docker compose up --detach --build` |
| Follow the logs | `docker compose logs --follow wa-mcp` |
| Stop the server | `docker compose down` |

To change the code, you also need [Node.js 26](https://nodejs.org) and [pnpm](https://pnpm.io/installation). The checks need no browser.

| Task | Command |
|---|---|
| Set up | `pnpm install` |
| Format | `pnpm format` |
| Lint and check format | `pnpm lint` |
| Type check | `pnpm typecheck` |
| Test | `pnpm test` |
| Build | `pnpm build` |
| Full verification | `pnpm verify` |

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start. Report security problems privately, as described in [SECURITY.md](SECURITY.md). For help, see [SUPPORT.md](SUPPORT.md).

## License

[MIT](LICENSE)

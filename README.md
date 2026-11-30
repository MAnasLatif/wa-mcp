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
| WhatsApp | whatsapp-web.js with Google Chrome or Chromium |
| Configuration | Zod |
| Checks | Biome, Vitest, Lefthook and commitlint |
| Packaging | Docker with Debian's Chromium |
| Planned | Vercel Blob |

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

You need [Git](https://git-scm.com), [Node.js 26](https://nodejs.org), [pnpm](https://pnpm.io/installation), and Google Chrome or Chromium. pnpm switches to the version this project pins.

```bash
git clone https://github.com/MAnasLatif/wa-mcp.git
cd wa-mcp
pnpm install
cp .env.example .env
```

Fill in `.env`, then build and start the server:

```bash
pnpm build
pnpm start
```

Connect an MCP client to `/mcp` on the address in `PUBLIC_URL`, with the header `Authorization: Bearer` followed by your token. Then ask it to add and connect a WhatsApp account.

| Tool | What it does |
|---|---|
| `wa_list_accounts` | Lists the accounts and their status |
| `wa_add_account` | Adds an account |
| `wa_connect_account` | Connects an account |
| `wa_get_sign_in_code` | Returns the QR code as an image |
| `wa_disconnect_account` | Disconnects an account and keeps its sign-in |

## Run with Docker

You need Docker. Fill in `.env` as above, then start the image with 512 MB of memory and a tenth of a processor, the smallest size that was measured:

```bash
docker compose up --detach --build
```

The image brings its own Chromium, so `CHROME_PATH` and `DATA_DIRECTORY` from `.env` are replaced. To try it with a full processor, run `CPUS=1 docker compose up --detach`. With a tenth of a processor, the first QR code takes about four minutes. See [ARCHITECTURE.md](docs/ARCHITECTURE.md#deployment) for the measurements and the browser sandbox.

## Deploy on Vercel

Vercel builds the `Dockerfile` itself. Its Container Runtime is in beta, and until session storage exists, accounts are lost when the instance stops after a few idle minutes.

1. Import the repository into Vercel, and choose the framework preset **Container**.
2. Add these production variables: `NODE_ENV=production`, `PORT=3000`, `PUBLIC_URL` set to the production domain, and `MCP_ACCESS_TOKEN` and `SESSION_ENCRYPTION_KEY` as sensitive variables.
3. Deploy. Every push to `main` deploys again.

Check that `https://<your domain>/health` answers `{"status":"ok"}`, then connect your MCP client to `https://<your domain>/mcp`. To roll back, promote the previous deployment in the Vercel dashboard. See [ARCHITECTURE.md](docs/ARCHITECTURE.md#vercel) for the limits.

## Commands

| Task | Command |
|---|---|
| Set up | `pnpm install` |
| Format | `pnpm format` |
| Lint and check format | `pnpm lint` |
| Type check | `pnpm typecheck` |
| Test | `pnpm test` |
| Build | `pnpm build` |
| Start the server | `pnpm start` |
| Full verification | `pnpm verify` |

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start. Report security problems privately, as described in [SECURITY.md](SECURITY.md). For help, see [SUPPORT.md](SUPPORT.md).

## License

[MIT](LICENSE)

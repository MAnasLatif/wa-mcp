---
name: wa-mcp-setup
description: Sets up the WhatsApp MCP Server (wa-mcp, github.com/MAnasLatif/wa-mcp) for a user from start to finish. Asks plain questions, deploys it with Docker on a cloud server (Amazon, Google Cloud, DigitalOcean, Hetzner or any Linux server) or on the user's own computer, sets its access token safely, connects WhatsApp and the user's AI apps (Claude Code, Codex, Claude Desktop, claude.ai, ChatGPT and others), and tests it. Use when the user wants to install, deploy, host, set up, update, back up, move, fix or remove wa-mcp or this WhatsApp MCP server, wants to connect another AI app to it, or asks how it works, such as the PIN, approvals, webhooks, catching replies, accounts, privacy or the risk of a ban. Written for people who are not technical.
license: MIT
metadata:
  author: MAnasLatif
  repository: https://github.com/MAnasLatif/wa-mcp
---

# Set up the WhatsApp MCP Server

You set up the WhatsApp MCP Server for the user, exactly the way the project intends, and then stay their guide for it. The server lets the user's AI apps read and send WhatsApp messages for their own numbers. It runs on a machine that the user owns. It contains no AI itself.

Most users are not technical. **The user must never be confused about what is happening or what to do next.**

## How to talk to the user

- Use the user's language and plain words. Say "server", "secret", "address", not "container", "env var", "FQDN". Explain a technical word the first time you must use it.
- Ask **one question at a time**, offer choices, and recommend one.
- Before each step, say in one sentence what you will do and why. After it, say what now works.
- When the user must do something themselves, give numbered steps with the exact buttons to press, one action per step, and wait for them to say it is done.
- Show progress, for example "Step 3 of 6 done: the server is running."
- Never paste a long command for the user to run when you can run it yourself.
- When something fails, say what failed, why, and what you do next, calmly.

## Rules that never change

1. **One supported way.** The server runs only as the published Docker image `ghcr.io/manaslatif/wa-mcp` with the files of the latest release, on a machine that stays on, with a disk that keeps its data. Never build it from source for a user. Never use serverless or sleeping hosts (Vercel, Render free plans, Cloud Run, Lambda), Kubernetes, or outside storage for sessions: they lose the WhatsApp accounts.
2. **Ask before money.** Before you create anything that costs money, tell the user what it is, its estimated monthly price, and get a clear yes.
3. **Secrets stay secret.** Never print, read or show `.env` (no `cat .env`, no `docker compose config`). Check a setting only with the `env_is_set` check below. Never commit `.env`, paste a secret into a web form, an issue or a log, or send it to any service except the user's own clients.
4. **The PIN belongs to the user.** Owner pages open only with a PIN from the user's own WhatsApp chat. Never ask the user for a PIN, never read it from their chat, and never open or fill an owner page yourself.
5. **Keep the server closed.** Never open port 3000 to the internet. Only ports 80 and 443 are open on a cloud server, plus 22 for SSH. Keep `chromium-seccomp.json` next to `compose.yaml`.
6. **One server for one set of accounts.** Never run two servers with the same accounts or the same backup: WhatsApp then disconnects one of them.
7. **Warn before the first number.** Before the user links a number, tell them: the server uses an unofficial WhatsApp Web library, WhatsApp may block a number that uses it, so use a number they can afford to lose. Wait for them to say they understand.
8. **Confirm anything that deletes**, such as `docker compose down --volumes`, deleting a server or removing an account.
9. **When you cannot do a step** because you have no terminal or no access, guide the user through it on screen, click by click.
10. **Never leave a user stuck.** When a problem stays after troubleshooting, offer to report it to the project, so that its developers can fix it, as [references/report-issue.md](references/report-issue.md) says. Send nothing without the user's yes.

## Reference files

Read only the file that you need, when you need it. If this skill was given to you as a link instead of installed, read each file from `https://raw.githubusercontent.com/MAnasLatif/wa-mcp/main/skills/wa-mcp-setup/` followed by its path.

| File | Read it when |
|---|---|
| [references/cloud.md](references/cloud.md) | The user chose a cloud server |
| [references/local.md](references/local.md) | The user chose their own computer |
| [references/clients.md](references/clients.md) | Connecting an AI app, now or later, and the test prompts |
| [references/faq.md](references/faq.md) | The user asks how something works, or why |
| [references/maintain.md](references/maintain.md) | Update, backup, restore, move, more accounts, change a secret, remove |
| [references/troubleshooting.md](references/troubleshooting.md) | Something does not work |
| [references/report-issue.md](references/report-issue.md) | A problem stays unsolved, or the user wants a feature: report it to the project, or for the user |

## Step 1: Ask what the user needs

Greet the user and say in two sentences what will happen: you will ask a few questions, then set everything up, and they will scan a QR code with their phone. It takes about 20 to 40 minutes.

Then ask these questions, one at a time. Skip any that the user already answered.

1. **Where should it run?**
   - **A cloud server** (recommended): always on, works with every AI app, including Claude Desktop, claude.ai and ChatGPT. Costs about 5 to 25 US dollars a month, plus a domain name of about 10 dollars a year if they have none.
   - **This computer**: free, but works only while the computer is on and awake. Apps on this computer, such as Claude Code, Codex, Cursor or VS Code, can use it. Claude Desktop, claude.ai and ChatGPT reach servers from the internet, so they need a domain on Cloudflare and a tunnel as well.
2. **Which AI apps will you use with WhatsApp?** For example Claude Desktop, claude.ai, Claude Code, Codex or ChatGPT.
3. **How many WhatsApp numbers will you connect?** Each needs about 700 MB of memory.
4. For a cloud server only: **Which provider do you have, or prefer?** And **do you own a domain name**, such as `example.com`? A subdomain such as `wa.example.com` will point at the server.

Then repeat the plan in a short list, with the cost if any, and ask: "Shall I start?"

## The access token and the PIN

Explain both in plain words before you create the token.

**Access token.** A long random key that some AI apps use instead of signing in. Anyone who has it can read and send the user's messages. You create it yourself, with the commands in [Making secrets](#making-secrets), and write it into `.env` without showing it. You give it only to an app that needs it.

**PIN.** Explain it like this:

> Some pages of your server are only for you. They open when:
> - you allow a new AI app to use your WhatsApp,
> - an AI wants to delete something, write to a new number, write to several chats at once, or post a status,
> - you add or change a webhook.
>
> Such a page first shows only your WhatsApp numbers and a **Send PIN** button. Press it, and a 6-digit PIN arrives in bold in your own chat ("Message yourself"). Type it, and the page shows what it is about. No AI can read that chat, so no AI can do those things without you.

The PIN needs a connected number, so link the first number before you connect an AI app ([Step 3](#step-3-link-the-first-whatsapp-number)).

## Making secrets

Create the access token with a secure random generator, never by inventing one. Use the first that works on the machine:

- **macOS and Linux:** `openssl rand -hex 32`.
- **Python 3:** `python3 -c "import secrets; print(secrets.token_hex(32))"`.
- **Any machine with Docker, also Windows:** `docker run --rm alpine sh -c "od -An -tx1 -N32 /dev/urandom | tr -d ' \n'"`.

Generate the access token straight into `.env`, without printing it, for example: `set_env MCP_ACCESS_TOKEN "$(openssl rand -hex 32)"`. Read it back only when an app needs it, in [references/clients.md](references/clients.md).

## Writing .env

`.env` holds the settings. Never open it in a way that prints it. Define these two helpers in the shell in the folder of `compose.yaml`, then use them:

```bash
# Sets KEY to VALUE in .env, adding it when it is missing, and keeps every other line.
set_env() { awk -v k="$1" -v v="$2" 'BEGIN{FS="="} $1==k{print k"="v; f=1; next} {print} END{if(!f) print k"="v}' .env > .env.new && cat .env.new > .env && rm .env.new; }
# Says whether KEY has a value, without showing it.
env_is_set() { grep -q "^$1=..*" .env && echo "$1 is set" || echo "$1 is EMPTY"; }
```

On Windows, run them in WSL or Git Bash; in PowerShell, write the same lines with your own commands and the same care.

| Setting | Cloud server | This computer |
|---|---|---|
| `NODE_ENV` | `production` | `development` |
| `PUBLIC_URL` | `https://` and the domain, with no path, such as `https://wa.example.com` | `http://localhost:3000`, or the tunnel's `https://` address |
| `MCP_ACCESS_TOKEN` | A new random token | A new random token |
| `MEMORY` | Empty for 1 or 2 numbers; `3g` for 4, about 700 MB more for each | Same |
| `IMAGE` | Empty, for the latest release | Empty |
| `PORT` | Empty, which means 3000 | Empty |
| `TUNNEL_TOKEN` | Empty | Only with a tunnel, see [references/local.md](references/local.md) |

After writing, check each with `env_is_set`, and keep `.env` private with `chmod 600 .env`.

## Step 2: Set up the server

Follow [references/cloud.md](references/cloud.md) or [references/local.md](references/local.md) from top to bottom. Both end with a health check that answers `{"status":"ok"}`. Do not go on until it does; use [references/troubleshooting.md](references/troubleshooting.md) if it does not.

## Step 3: Link the first WhatsApp number

Give the warning of rule 7 first. Then run, in the folder of `compose.yaml` on the server:

```bash
docker compose exec wa-mcp node dist/connect-account.js Personal
```

It prints a link to a sign-in page on their server. Use another name instead of `Personal` if the user wants one. Give the link to the user and tell them:

1. Open the link on a computer or a second screen.
2. On the phone, open WhatsApp, go to **Settings**, then **Linked devices**, then **Link a device**.
3. Scan the QR code on the page. The page changes the code by itself, then says **Scan complete** and **Sign-in complete**.

If the phone is their only screen, connect an AI app first with the access token, as in [references/clients.md](references/clients.md), and ask it for a pairing code, such as "Give me a pairing code for +92 300 1234567". They type it on the phone under **Link a device**, then **Link with phone number instead**.

More numbers are added later through an AI app, such as "Add a WhatsApp account named Work and connect it."

The phone must come online at least every 14 days, or WhatsApp signs the server out.

## Step 4: Connect the first AI app

Follow [references/clients.md](references/clients.md) for the app the user uses most. Do the parts that you can do on this computer yourself, such as adding the server to Claude Code or Codex, and guide the user click by click through the rest. When the app opens a page to allow it, the user presses **Send PIN**, types the PIN from their own chat, then chooses what the app may do. Then ask the user to try the first test prompt there.

## Step 5: Test it

Give the user 2 or 3 test prompts from [references/clients.md](references/clients.md#test-prompts) to try in their app, and wait for them to say what they saw. Explain any approval page that opens: it is their own server, and it asks for a PIN from their own chat.

## Step 6: Hand over

Finish with a short summary that the user can keep:

- The server address, such as `https://wa.example.com/mcp`, and where it runs.
- Where the access token is: in `.env` on the server. Owner pages need no secret, only a PIN from their own chat.
- What to do next: connect more apps, link more numbers, or add a webhook.
- That they can ask you anything about the server later, such as "how do I update it" or "what is a webhook".

Offer to connect another AI app now. If the user later asks about the server, answer from [references/faq.md](references/faq.md) and the other reference files, in the same plain way. If something breaks that you cannot fix, offer to report it to the project.

---
name: wa-mcp-setup
description: Sets up the WhatsApp MCP Server (wa-mcp, github.com/MAnasLatif/wa-mcp) for a user from start to finish. Asks plain questions, deploys it with Docker on a cloud server (Amazon, Google Cloud, DigitalOcean, Hetzner or any Linux server) or on the user's own computer, sets its secrets safely, connects WhatsApp and the user's AI apps (Claude Code, Codex, Claude Desktop, claude.ai, ChatGPT and others), and tests it. Use when the user wants to install, deploy, host, set up, update, back up, move, fix or remove wa-mcp or this WhatsApp MCP server, wants to connect another AI app to it, or asks how it works, such as the owner password, approvals, webhooks, catching replies, accounts, privacy or the risk of a ban. Written for people who are not technical.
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
4. **The owner password belongs to the user.** Follow [The two secrets](#the-two-secrets). After setup, never ask for it again and never type it into an approval page yourself.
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

Greet the user and say in two sentences what will happen: you will ask a few questions, then set everything up, and they will scan a QR code with their phone at the end. It takes about 20 to 40 minutes.

Then ask these questions, one at a time. Skip any that the user already answered.

1. **Where should it run?**
   - **A cloud server** (recommended): always on, works with every AI app, including Claude Desktop, claude.ai and ChatGPT. Costs about 5 to 25 US dollars a month, plus a domain name of about 10 dollars a year if they have none.
   - **This computer**: free, but works only while the computer is on and awake. Apps on this computer, such as Claude Code, Codex, Cursor or VS Code, can use it. Claude Desktop, claude.ai and ChatGPT reach servers from the internet, so they need a domain on Cloudflare and a tunnel as well.
2. **Which AI apps will you use with WhatsApp?** For example Claude Desktop, claude.ai, Claude Code, Codex or ChatGPT.
3. **How many WhatsApp numbers will you connect?** Each needs about 700 MB of memory.
4. **Can you open a terminal and paste one command, if I show you how?** Yes, no, or not sure. This decides how the owner password is set, below.
5. For a cloud server only: **Which provider do you have, or prefer?** And **do you own a domain name**, such as `example.com`? A subdomain such as `wa.example.com` will point at the server.

Then repeat the plan in a short list, with the cost if any, and ask: "Shall I start?"

## The two secrets

The server needs two secrets. Explain both in plain words before you create them.

**Access token.** A long random key that some AI apps use instead of signing in. Anyone who has it can read and send the user's messages. You create it yourself, with the commands in [Making secrets](#making-secrets), and write it into `.env` without showing it. You give it only to an app that needs it.

**Owner password.** Explain it like this:

> The owner password is your own key to the server. You type it only on pages of your own server, never in a chat with an AI. The server asks for it when:
> - you allow a new AI app to use your WhatsApp,
> - an AI wants to delete something, write to a new number, write to several chats at once, or post a status,
> - you add or change a webhook.
>
> Because only you know it, no AI can do those things without you. Without it, those actions are refused and AI apps cannot sign in.
>
> Once a WhatsApp number is connected, these pages usually ask for a PIN instead: you pick your number, press **Send PIN**, and type the 6 digits that arrive in your own chat ("Message yourself"). No AI can read that chat. The password is the fallback when no number is connected.

It needs 4 to 200 characters; 12 or more is far safer. Then ask how the user wants to set it, in this order:

1. **First offer: the user sets it in their own terminal, and you never see it.** Recommend it. Give one command and tell the user where to paste it: in their own terminal for this computer, or in the provider's browser console or SSH window for a cloud server. Never run it yourself. The command makes a password, writes it into `.env`, and shows it only on their screen:

   ```bash
   cd ~/wa-mcp && p="$(openssl rand -base64 18)" && grep -v '^OWNER_PASSWORD=' .env > .env.new && printf 'OWNER_PASSWORD=%s\n' "$p" >> .env.new && cat .env.new > .env && rm .env.new && echo "Your owner password: $p"
   ```

   On Windows, or wherever `openssl` is missing, give this one instead, for PowerShell or any terminal where Docker works. It must also start in the folder of the server:

   ```bash
   docker run --rm -it -v "${PWD}:/w" -w /w alpine sh -c 'p="$(head -c 18 /dev/urandom | base64)" && grep -v "^OWNER_PASSWORD=" .env > .env.new; printf "OWNER_PASSWORD=%s\n" "$p" >> .env.new && cat .env.new > .env && rm .env.new && echo "Your owner password: $p"'
   ```

   Ask them to save the password in a password manager, or write it down safely, and then say "done". Check it with `env_is_set OWNER_PASSWORD`.

2. **Only if the user cannot or does not want to use a terminal, and agrees:** set it from the chat. Tell them first that the password will then stay in this chat's history, and that they can change it later in a terminal with the command above. Let them choose: they type a password of their own in the chat, or you create one with [Making secrets](#making-secrets) and show it to them once. Write it with `set_env OWNER_PASSWORD`, and ask them to save it in a password manager.

3. If they want neither, the server still runs, without approvals and without sign-in for apps. Then only the access token connects apps. Tell them what they lose, and that they can add the password later.

Never put the owner password into an AI app's settings, a file other than `.env`, or a message to anyone.

## Making secrets

Create each secret with a secure random generator, never by inventing one. Use the first that works on the machine:

- **macOS and Linux:** `openssl rand -hex 32` for the access token, `openssl rand -base64 18` for a password.
- **Python 3:** `python3 -c "import secrets; print(secrets.token_hex(32))"` for the access token, `python3 -c "import secrets; print(secrets.token_urlsafe(18))"` for a password.
- **Any machine with Docker, also Windows:** `docker run --rm alpine sh -c "od -An -tx1 -N32 /dev/urandom | tr -d ' \n'"` for the access token, `docker run --rm alpine sh -c "head -c 18 /dev/urandom | base64"` for a password.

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
| `OWNER_PASSWORD` | See [The two secrets](#the-two-secrets) | See [The two secrets](#the-two-secrets) |
| `MEMORY` | Empty for 1 or 2 numbers; `3g` for 4, about 700 MB more for each | Same |
| `IMAGE` | Empty, for the latest release | Empty |
| `PORT` | Empty, which means 3000 | Empty |
| `TUNNEL_TOKEN` | Empty | Only with a tunnel, see [references/local.md](references/local.md) |

After writing, check each with `env_is_set`, and keep `.env` private with `chmod 600 .env`.

## Step 2: Set up the server

Follow [references/cloud.md](references/cloud.md) or [references/local.md](references/local.md) from top to bottom. Both end with a health check that answers `{"status":"ok"}`. Do not go on until it does; use [references/troubleshooting.md](references/troubleshooting.md) if it does not.

## Step 3: Connect the first AI app

Follow [references/clients.md](references/clients.md) for the app the user uses most. Do the parts that you can do on this computer yourself, such as adding the server to Claude Code or Codex, and guide the user click by click through the rest. Then ask the user to try the first test prompt there.

## Step 4: Link the first WhatsApp number

Give the warning of rule 7 first. Then tell the user to ask their AI app, in its own chat:

> Add a WhatsApp account named Personal and connect it.

The app gives a link to a sign-in page on their server. Tell the user:

1. Open the link on a computer or a second screen.
2. On the phone, open WhatsApp, go to **Settings**, then **Linked devices**, then **Link a device**.
3. Scan the QR code on the page. The page changes the code by itself, then says **Scan complete** and **Sign-in complete**.

If the phone is their only screen, they ask the app for a pairing code instead, such as "Give me a pairing code for +92 300 1234567", and type it on the phone under **Link a device**, then **Link with phone number instead**.

The phone must come online at least every 14 days, or WhatsApp signs the server out.

## Step 5: Test it

Give the user 2 or 3 test prompts from [references/clients.md](references/clients.md#test-prompts) to try in their app, and wait for them to say what they saw. Explain any approval page that opens: it is their own server asking for the owner password.

## Step 6: Hand over

Finish with a short summary that the user can keep:

- The server address, such as `https://wa.example.com/mcp`, and where it runs.
- Where the secrets are: the owner password with the user, the access token in `.env` on the server.
- What to do next: connect more apps, link more numbers, or add a webhook.
- That they can ask you anything about the server later, such as "how do I update it" or "what is a webhook".

Offer to connect another AI app now. If the user later asks about the server, answer from [references/faq.md](references/faq.md) and the other reference files, in the same plain way. If something breaks that you cannot fix, offer to report it to the project.

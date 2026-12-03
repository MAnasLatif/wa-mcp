# This computer

Run the published server on the user's own computer. It takes about 10 minutes. Tell the user first:

- It works only while the computer is on and awake. Set the computer not to sleep while it should answer.
- AI apps on this computer, such as Claude Code, Codex, Cursor or VS Code, reach it at `http://localhost:3000/mcp`.
- Claude Desktop's and claude.ai's connectors and ChatGPT reach servers from the internet, never `localhost`. For them, either move to a cloud server later, or add a Cloudflare Tunnel, which needs a domain on Cloudflare (section 6).

## 1. Install Docker

| System | What to install |
|---|---|
| macOS or Windows | [Docker Desktop](https://docs.docker.com/desktop/). On Windows, keep the WSL 2 option on. |
| Linux | Docker Engine with the Compose plugin, from [Docker's guide](https://docs.docker.com/engine/install/) |

Start Docker Desktop once and wait until it says it is running. In **Settings → Resources**, give it at least 2 GB of memory, plus about 700 MB for each number after the first two. Then check:

```bash
docker --version
docker compose version
```

If you cannot install it yourself, guide the user through the installer click by click.

## 2. Get the files

On macOS and Linux:

```bash
mkdir -p ~/wa-mcp && cd ~/wa-mcp
curl -fsSLO https://github.com/MAnasLatif/wa-mcp/releases/latest/download/compose.yaml
curl -fsSLO https://github.com/MAnasLatif/wa-mcp/releases/latest/download/chromium-seccomp.json
curl -fsSL -o .env https://github.com/MAnasLatif/wa-mcp/releases/latest/download/env.example
chmod 600 .env
```

On Windows, in PowerShell, use the same lines with `mkdir -Force ~/wa-mcp; cd ~/wa-mcp`, write `curl.exe` instead of `curl`, and leave out `chmod`.

## 3. Fill in .env

Define `set_env` and `env_is_set` from SKILL.md in this shell, then:

```bash
set_env NODE_ENV development
set_env PUBLIC_URL http://localhost:3000
set_env MCP_ACCESS_TOKEN "$(openssl rand -hex 32)"
```

Use another generator from SKILL.md where `openssl` is missing. Then set the owner password as SKILL.md says, in **The two secrets**, and check each setting with `env_is_set`.

## 4. Start

Start only the server, named `wa-mcp`, without Caddy, which is for cloud servers:

```bash
docker compose pull wa-mcp
docker compose up --detach wa-mcp
```

Never run `docker compose up` without a service name on this computer: it also starts Caddy, which wants ports 80 and 443. The server starts again when Docker starts.

## 5. Check

```bash
docker compose ps
curl http://localhost:3000/health
```

Within a minute `docker compose ps` shows `wa-mcp` as `healthy`, and `curl` prints `{"status":"ok"}`. If not, read `docker compose logs wa-mcp` and [troubleshooting.md](troubleshooting.md).

Tell the user: "Your server is running on this computer." The address for AI apps on this computer is `http://localhost:3000/mcp`. Go on with **Step 3** of SKILL.md, or with section 6 first if the user needs Claude Desktop, claude.ai or ChatGPT.

## 6. Optional: a Cloudflare Tunnel for Claude Desktop, claude.ai and ChatGPT

This gives the server on this computer a public `https://` address, without opening any port. The user needs a domain whose DNS is on Cloudflare. If they have none, recommend a cloud server instead.

1. **Create the tunnel** with the official `cloudflared` image. The login opens a Cloudflare page in the browser, where the user chooses the domain.

   ```bash
   mkdir -p ~/.cloudflared
   cloudflared() { docker run --rm -v "$HOME/.cloudflared:/home/nonroot/.cloudflared" cloudflare/cloudflared:2026.11.2 "$@"; }
   cloudflared tunnel login
   cloudflared tunnel create wa-mcp
   cloudflared tunnel route dns wa-mcp wa.example.com
   ```

2. **Save the tunnel's token** into `.env` without showing it, and switch the address:

   ```bash
   set_env TUNNEL_TOKEN "$(cloudflared tunnel token wa-mcp)"
   set_env PUBLIC_URL https://wa.example.com
   ```

   Keep `NODE_ENV=development`. Sign-in pages and every link now use the tunnel's address, so use `https://wa.example.com/mcp` in every app from now on, also on this computer, and connect apps that you connected before again.

3. **Add the tunnel** as `compose.override.yaml` next to `compose.yaml`, which Compose reads by itself:

   ```yaml
   # Publishes the server at the hostname of a Cloudflare Tunnel, whose token is TUNNEL_TOKEN in .env.
   services:
     tunnel:
       image: cloudflare/cloudflared:2026.11.2@sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6
       environment:
         TUNNEL_TOKEN: ${TUNNEL_TOKEN:-}
         TUNNEL_URL: http://wa-mcp:${PORT:-3000}
       command: [tunnel, --no-autoupdate, run]
       depends_on:
         wa-mcp:
           condition: service_healthy
       cap_drop: [ALL]
       security_opt: [no-new-privileges:true]
       restart: unless-stopped
   ```

4. **Start both**, and check:

   ```bash
   docker compose up --detach wa-mcp tunnel
   curl https://wa.example.com/health
   ```

While the tunnel runs, the server is reachable from the internet, protected by its secrets. To stop only the tunnel, run `docker compose stop tunnel`.

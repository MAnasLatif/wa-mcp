# Troubleshooting

Find the cause before you change anything, and tell the user in one sentence what failed and what you will do. First run, in the folder with `compose.yaml`:

```bash
docker compose ps
docker compose logs --tail 100 wa-mcp
```

On a cloud server, also `docker compose logs --tail 100 caddy`. `curl http://127.0.0.1:3000/health` on the machine tells whether the server itself runs. The logs never contain secrets or messages, so you may read them; never read `.env`.

| Problem | Cause and fix |
|---|---|
| `Cannot connect to the Docker daemon`, or `docker` is not found | Docker is not running or not installed. Start Docker Desktop and wait until it runs, or install Docker as in the setup. On Linux, log out and in again after `usermod`, or use `sudo` |
| `wa-mcp` restarts, and its log says `Invalid configuration` | The log names the setting. `PUBLIC_URL` must start with `https://` and have no path, except `http://localhost:3000` with `NODE_ENV=development`. The token needs at least 32 characters. Fix it with `set_env`, then start again |
| `https://` address gives a certificate or connection error | The DNS record does not point at the machine yet, or ports 80 and 443 are closed in the provider's firewall. `docker compose logs caddy` says why. On Cloudflare, the record must be **DNS only** |
| `wa-mcp` is `unhealthy`, or `dependency failed to start` | Read the log of `wa-mcp`. With version 0.2.0 or older, `set_env PORT 3000`. Then start again |
| Caddy says `port is already allocated` | Something else uses port 80 or 443. On a cloud server with nginx, follow [Behind an existing nginx](https://github.com/MAnasLatif/wa-mcp#behind-an-existing-nginx). On this computer, start only `wa-mcp`, and stop Caddy with `docker compose rm --stop --force caddy` |
| `port 3000 is already allocated` | Another program uses port 3000 on this machine. Stop it, or `set_env PORT 3001` and use port 3001 in `PUBLIC_URL` and the app addresses |
| `docker compose up` cannot read `chromium-seccomp.json` | Download it into the folder with `compose.yaml`, as in the setup |
| `docker compose pull` says `denied` | An old sign-in to `ghcr.io` is used. Run `docker logout ghcr.io`; the image needs none |
| A page says to connect an account first | No number is connected, so no PIN can be sent. Run `docker compose exec wa-mcp node dist/connect-account.js Personal` and open the link it prints |
| The app gets `401` | With the access token: it is wrong, or `Bearer ` is missing before it. With sign-in: the app was disconnected; connect it again |
| No PIN arrives | The phone of the chosen number is offline, or the number is disconnected. Open WhatsApp on the phone, then press **Send PIN** again |
| The app cannot register | Choose **Register automatically** where the app asks |
| The app gets `403` | The app uses another address than `PUBLIC_URL`, or a proxy changes the `Host` header |
| Claude Desktop, claude.ai or ChatGPT cannot reach `localhost` | They reach servers from the internet. Use a cloud server, or a tunnel from [local.md](local.md) |
| A tool is missing | The app was not allowed to use it. Connect it again and choose more |
| A page says too many wrong PINs | The link no longer works. Ask the app for a new link, or connect the app again |
| Numbers disconnect, or exit code 137 | Out of memory. Raise `MEMORY` and the machine's memory ([maintain.md](maintain.md)) |
| `Another server uses this data volume` | Another copy of the server uses the same data. Stop it. After a crash, the lock ends by itself within 20 seconds |
| A number shows `signed_out` | It was removed on the phone, or the phone was offline about 14 days. Connect it again and scan a new code |
| The log warns about `browser.sandbox` | The machine does not allow the browser's sandbox. The server still works, less isolated. Check that `chromium-seccomp.json` belongs to the same release |

If none fits, or the fix does not help, tell the user what you found and offer to report it to the project, as [report-issue.md](report-issue.md) says. The README's [Troubleshooting](https://github.com/MAnasLatif/wa-mcp#troubleshooting) section has the latest list.

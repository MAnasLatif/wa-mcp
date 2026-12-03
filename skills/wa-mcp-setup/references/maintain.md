# Look after the server

Run every command in the folder with `compose.yaml`, usually `~/wa-mcp`, on the machine where the server runs. Explain each task in one sentence before you run it.

**Which services to start.** On a cloud server, `docker compose up --detach` starts the server and Caddy. On this computer, always name the services: `docker compose up --detach wa-mcp`, or `docker compose up --detach wa-mcp tunnel` with a tunnel. Below, START means the right one of these.

| Task | Command |
|---|---|
| See the status | `docker compose ps` |
| Follow the logs | `docker compose logs --follow wa-mcp` (Ctrl+C stops following) |
| Apply a change in `.env` | START |
| Restart | `docker compose restart` |
| Stop | `docker compose down` |

## Update

1. Read the release notes at <https://github.com/MAnasLatif/wa-mcp/releases> since the version in use, and tell the user in plain words what changes. When they say to download `compose.yaml` or `chromium-seccomp.json` again, do that as in the setup. Add any new setting to `.env` with `set_env`; never overwrite `.env`.
2. Take a backup, below, so that a rollback can restore the data too.
3. Run `docker compose pull`, then START with `--remove-orphans` added.
4. Check the health as in the setup, then `docker image prune --force` to remove the old image.

The accounts and apps stay. To stay on a version, set `IMAGE`, such as `set_env IMAGE ghcr.io/manaslatif/wa-mcp:0.3.0`, and START. To go back, set the earlier version the same way.

## Back up

The best backup on a cloud server is a snapshot of its disk in the provider's console. To copy only the accounts, apps, webhooks and sessions into one file:

```bash
docker compose stop wa-mcp
(umask 077; docker compose run --rm --no-deps -T --entrypoint tar wa-mcp \
  -cz -C /data --exclude ./server.lock . > sessions.tar.gz)
docker compose start wa-mcp
tar -tzf sessions.tar.gz > /dev/null && echo "The backup can be read"
```

Tell the user: the backup can sign in to every number without the phone. Keep it as private as a password, outside the server.

## Restore or move

1. Set up the new machine with the setup steps up to `.env`, and copy `sessions.tar.gz` and the old `.env` into the folder. Do not start it yet.
2. Stop the old server with `docker compose down`. Never run both: WhatsApp then disconnects one.
3. On the new machine, before the first start:

   ```bash
   docker compose run --rm --no-deps -T --entrypoint tar wa-mcp -xz -C /data < sessions.tar.gz
   ```

4. START, and check the health. When the address changes, such as from this computer to a cloud server, set `PUBLIC_URL` and `NODE_ENV` for the new place before starting, point the domain at the new machine, and connect every app again with the new address.

## More numbers

Each number needs about 700 MB. Set `MEMORY`, such as `set_env MEMORY 3g` for four, and START. On a cloud server, the machine needs that much memory plus about 500 MB; resize it in the provider's console first, after asking the user about the new price. On this computer, raise Docker Desktop's memory too.

## Change a secret

- **Owner password:** the user runs the owner password command of SKILL.md again, or you set it from the chat as SKILL.md allows. Then START. Apps stay connected.
- **Access token**, when it leaked or an app that used it should stop: `set_env MCP_ACCESS_TOKEN "$(openssl rand -hex 32)"`, START, then update every app that uses the token ([clients.md](clients.md)).

## Remove everything

Confirm first, in plain words: this deletes every linked number, every app permission, webhook and certificate on this machine, and cannot be undone. Offer a backup first.

```bash
docker compose down --volumes
docker image rm ghcr.io/manaslatif/wa-mcp:latest
```

Then tell the user to remove the server on each phone under **Settings → Linked devices**, to delete the cloud machine, its static address and its DNS record if they want to stop paying, and to remove the connector from each AI app.

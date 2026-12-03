# Cloud server

Set up the server on a Linux machine in the cloud, with HTTPS at the user's own domain. It takes about 20 minutes once the machine exists.

You need, from the user: a provider account, a domain or subdomain whose DNS they control, and a phone with WhatsApp.

## 1. Choose the size

Plan about 700 MB of memory for each WhatsApp number and 100 MB for the server, and at least 20 GB of disk. Use Ubuntu 24.04 LTS. Both Intel or AMD (amd64) and ARM (arm64) machines work.

| Numbers | Memory | Examples |
|---|---|---|
| 1 or 2 | 2 GB | Amazon EC2 `t3.small` or `t4g.small`, Google Compute Engine `e2-small`, a 2 GB DigitalOcean Droplet, a small Hetzner Cloud server |
| 3 or 4 | 4 GB | EC2 `t3.medium` or `t4g.medium`, Compute Engine `e2-medium`, a 4 GB Droplet |

Prices change. Look up the current monthly price of the size you pick, in the provider's CLI or pricing page, and tell the user before you create anything.

## 2. Create the machine

First check whether you can create it yourself. Run the check of the user's provider:

| Provider | Signed-in check |
|---|---|
| Amazon Web Services | `aws sts get-caller-identity` |
| Google Cloud | `gcloud auth list` and `gcloud config get-value project` |
| DigitalOcean | `doctl account get` |
| Hetzner Cloud | `hcloud context active` |

### A. The provider's CLI is signed in

Plan the resources, show the user the list and the monthly cost, and wait for a yes:

- A machine named `wa-mcp` with Ubuntu 24.04 LTS and the size from step 1, in a region close to the user.
- An SSH key that you can use. Use an existing one of the user's on this computer, or create one with `ssh-keygen -t ed25519 -f ~/.ssh/wa-mcp -N ""` and upload its `.pub` file to the provider.
- A firewall that allows incoming TCP 22, 80 and 443, and UDP 443. Nothing else, and never 3000. On Amazon this is a security group; on Google Cloud a firewall rule with a network tag on the machine.
- A public address that stays the same after a restart, such as an Elastic IP on Amazon or a static external address on Google Cloud. Providers may charge for a public IPv4 address, so include it in the cost.

List the current images and sizes with the CLI instead of guessing their names, for example `hcloud server-type list`, `doctl compute size list`, `gcloud compute machine-types list --filter="zone:ZONE"`, or the SSM parameter `/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id` on Amazon (`arm64` for Graviton sizes). Create the resources, then note the public IPv4 address.

### B. No signed-in CLI

Guide the user through the provider's web console, click by click, to create the same machine and firewall as in A. Ask them to add an SSH key you created, or to give you the key they downloaded. Then ask for the public IPv4 address.

If you have no terminal at all, the user runs every command below in the provider's browser terminal instead, such as EC2 Instance Connect, SSH-in-browser on Google Cloud, the Droplet Console on DigitalOcean or the Console on Hetzner. Give them one command block at a time, and ask them to paste back only the last lines of its output, never `.env`.

## 3. Point the domain

At the user's DNS provider, add an `A` record from the subdomain, such as `wa.example.com`, to the machine's IPv4 address, and an `AAAA` record if it has IPv6. On Cloudflare, set the record to **DNS only**, the grey cloud, so that the server can get its certificate. Do it yourself if you have access to the DNS provider's API or CLI and the user agrees; otherwise guide the user.

Check it, and wait until it prints the address:

```bash
dig +short wa.example.com
```

## 4. Install Docker

Connect with `ssh ubuntu@ADDRESS` (Amazon and many others) or `ssh root@ADDRESS` (DigitalOcean, Hetzner), with `-i` and the key file when needed. On the machine, install Docker Engine from Docker's own repository, as [Docker's guide for Ubuntu](https://docs.docker.com/engine/install/ubuntu/) shows:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"
```

Log out and in again, so that `docker` works without `sudo`, then check `docker --version` and `docker compose version`. If Docker's guide differs by then, follow the guide.

## 5. Get the files

```bash
mkdir -p ~/wa-mcp && cd ~/wa-mcp
curl -fsSLO https://github.com/MAnasLatif/wa-mcp/releases/latest/download/compose.yaml
curl -fsSLO https://github.com/MAnasLatif/wa-mcp/releases/latest/download/chromium-seccomp.json
curl -fsSL -o .env https://github.com/MAnasLatif/wa-mcp/releases/latest/download/env.example
chmod 600 .env
```

`chromium-seccomp.json` lets the browser inside the server keep its own sandbox, so pages and files from strangers stay isolated. Never delete it.

## 6. Fill in .env

Define `set_env` and `env_is_set` from SKILL.md in this shell, then:

```bash
set_env NODE_ENV production
set_env PUBLIC_URL https://wa.example.com
set_env MCP_ACCESS_TOKEN "$(openssl rand -hex 32)"
```

For 3 or more numbers, also `set_env MEMORY 3g` (4 numbers), or about 700 MB more for each. Then set the owner password as SKILL.md says, in **The two secrets**: first offer that the user runs the command themselves in this machine's terminal or browser console. Check every setting with `env_is_set`.

## 7. Start

```bash
docker compose pull
docker compose up --detach
```

This starts the server and Caddy, which gets the HTTPS certificate for the domain by itself. Both start again after a reboot.

If something already uses ports 80 and 443 on this machine, such as nginx, do not start Caddy: follow the README section [Behind an existing nginx](https://github.com/MAnasLatif/wa-mcp#behind-an-existing-nginx) instead.

## 8. Check

```bash
docker compose ps
curl https://wa.example.com/health
```

Within a minute `docker compose ps` shows `wa-mcp` as `healthy`, and `curl` prints `{"status":"ok"}`. The first certificate can take another minute. If not, read `docker compose logs wa-mcp caddy` and [troubleshooting.md](troubleshooting.md).

Tell the user: "Your server is running at https://wa.example.com." The address for AI apps is `https://wa.example.com/mcp`. Go on with **Step 3** of SKILL.md.

# Cloud server guide: AidenHQ

> Rent a server from Hetzner, DigitalOcean or Hostinger and have AidenHQ installed on first boot, without opening a terminal. Make your private setup link in the browser, paste one script, open the link.

The interactive guide is at https://aidenhq.ai/install/cloud/ . It makes a private setup token in your browser (32 random bytes, base64url), fills the SHA-256 hex of that token, your email and your optional name into the script below, and builds your link `https://<server ipv4>:8446/setup?token=<token>`. Nothing is sent to aidenhq.ai. The script you paste carries your email, your name and the hash, and your provider stores it; only the raw token stays out of it. A second server needs a fresh token (the guide's New server button).

You need: a cloud account, an email address, an authenticator app on your phone, and about 15 minutes.

The script (the guide fills `{{EMAIL}}`, `{{NAME}}` (your optional name, quote-escaped, empty when left blank) and `{{HASH}}`):

```sh
#!/bin/sh
set -eu
OWNER_EMAIL='{{EMAIL}}'
OWNER_NAME='{{NAME}}'
SETUP_TOKEN_HASH='{{HASH}}'
curl -fsSL https://get.aidenhq.ai -o /root/aidenhq-install.sh
AIDENHQ_OWNER_EMAIL="$OWNER_EMAIL" AIDENHQ_OWNER_NAME="$OWNER_NAME" sh /root/aidenhq-install.sh --one-click --exposure public --setup-token-hash "$SETUP_TOKEN_HASH"
```

## Hetzner

Cloud Console, Create server: Falkenstein, Nuremberg or Helsinki, Ubuntu 24.04, Cost-Optimized CX33 (4 vCPU, 8 GB, 80 GB; 8.49 euro a month excluding VAT; in another location, or for more room, Regular Performance CPX32 with 160 GB), public IPv4, paste the script into Cloud config. Cloud firewall: allow TCP 22, 443, 8446.

## DigitalOcean

Create, Droplets: nearest region, Ubuntu 24.04 (LTS) x64, Basic 8 GB / 4 vCPUs / 160 GB ($48 a month), a password or SSH key, Additional Options, Startup scripts (user data): paste the script. Cloud firewall: allow TCP 22, 443, 8446.

## Hostinger (API setup)

Hostinger documents post-install scripts through its API only; no hPanel paste field was found. Buy KVM 4 (4 vCPU, 16 GB, 200 GB; $12.99 a month on the 24-month term). Create an API token at hpanel.hostinger.com/profile/api. With `Authorization: Bearer <token>` on `https://developers.hostinger.com`: `POST /api/vps/v1/post-install-scripts` with `{"name": "aidenhq-setup", "content": "<script>"}` (the reply has the script id); `GET /api/vps/v1/templates` and `GET /api/vps/v1/virtual-machines` for the Ubuntu 24.04 template id and your server's id; `POST /api/vps/v1/virtual-machines/<vm id>/recreate` with `{"template_id": <id>, "post_install_script_id": <id>, "ssh_keys": ["<your public SSH key>"]}` (the key lets you log in later; a VPS awaiting first setup takes `/setup` with the same body plus `data_center_id`). Firewall in hPanel: allow TCP 22, 443, 8446.

## Open your link

Enter the server's IPv4 address in the guide, then Open setup. The install takes about 10 minutes after the server is created; if the page does not load, wait a minute and retry. A certificate warning means stop: a working install never shows one. The link works once and for 24 hours.

If it never loads: check the provider's firewall, read the provider console's log, or `ssh root@<ip> tail -50 /var/log/aidenhq-install.log` (once the install has finished root SSH is off: connect as `aidenhq`, or `ubuntu` if your image already had that user; the log's "service user:" line names it; use sudo). Lost link before creating your account: as the service user in `~/aidenhq`, `sudo OWNER_EMAIL=<email> ops/setup.sh --unattended --link`.

---

Install guide: [aidenhq.ai/install](https://aidenhq.ai/install/index.md). All pages: [llms.txt](https://aidenhq.ai/llms.txt).

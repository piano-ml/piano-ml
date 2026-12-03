# Ansible: poney.pianoml.org

The host runs two PianoML environments behind one edge Caddy:

| Environment | Images      | Site              | API                   | Directory              |
|-------------|-------------|-------------------|-----------------------|------------------------|
| prod        | `:main`     | prod.pianoml.org  | api.prod.pianoml.org  | `/opt/pianoml/prod`    |
| staging     | `:develop`  | poney.pianoml.org | api.poney.pianoml.org | `/opt/pianoml/staging` |

- Each environment is the root `docker-compose.yaml` with its own `.env` and Postgres (`data/postgres`).
- The edge stack (`deploy/edge`, in `/opt/pianoml/edge`) holds ports 80/443 and the Let's Encrypt
  certificates (`data/tls`). It proxies to `pianoml-<env>-frontend` / `pianoml-<env>-backend` on the shared
  `pianoml-edge` network.
- Environments, host names and image tags are in `group_vars/poney/vars.yml`. Every host name needs its DNS
  record first: Caddy asks for its certificate as soon as the name is listed.

The host has no sudo: Ansible connects as `root` with an SSH key (`inventory.yml`).

```sh
cd deploy/ansible
ansible-galaxy collection install -r requirements.yml
VAULT="--vault-password-file ~/.ansible/pianoml-vault-pass"

# Equip a fresh Debian 13 host: upgrades, unattended security updates, key-only SSH, nftables firewall
# (22, 80, 443 in), Docker + compose plugin from download.docker.com, log rotation, weekly image prune.
ansible-playbook site.yml

# Deploy the edge and every environment (pulls the images; a changed stack is recreated).
ansible-playbook deploy.yml $VAULT
# Only one environment (the other is not touched).
ansible-playbook deploy.yml $VAULT -e only=staging

# Replace an environment's database with a copy of the production Cloud SQL database (gcloud logged in on
# this machine: export to a temporary bucket, deleted afterwards). Everything in that database is lost.
ansible-playbook restore-db.yml $VAULT -e env=prod
```

Secrets (ACME email; per environment: database password, JWT secret; shared: Resend, YouTube, R2 keys) are
in `group_vars/poney/vault.yml`, encrypted with Ansible Vault (the variables are listed in
`vault.example.yml`). The vault password is kept out of the repository, in `~/.ansible/pianoml-vault-pass`
(mode 600); share it through a password manager.

```sh
ansible-vault edit group_vars/poney/vault.yml --vault-password-file ~/.ansible/pianoml-vault-pass
```

The firewall only filters traffic to the host: ports published by containers bypass it (Docker forwards them),
so only the edge Caddy publishes ports.

## Moving pianoml.org to this host

`deploy.yml` checks the public DNS of every listed name (A, and AAAA if any, must point to this host only)
before writing the Caddyfile: it stops instead of letting Caddy fail Let's Encrypt validations.

1. A few hours before: lower the TTL of `pianoml.org`, `www.pianoml.org` and `api.pianoml.org` to 300 s
   (they are 10800 s: wait that long for the old TTL to expire).
2. Copy the data, just before the DNS change (writes on Cloud Run after this point are lost):
   `ansible-playbook restore-db.yml $VAULT -e env=prod`
3. DNS at Gandi: `pianoml.org` A `51.159.71.181` and AAAA `2001:bc8:610:0:224:ecff:fef2:2aea` (replacing
   Google's records); `www.pianoml.org` and `api.pianoml.org` CNAME `pianoml.org` (replacing
   `ghs.googlehosted.com`).
4. Once the names resolve to this host on public DNS, in `group_vars/poney/vars.yml`, prod:
   ```yaml
   site_host: pianoml.org
   site_aliases: [www.pianoml.org]        # the frontend redirects www to pianoml.org
   site_redirects: [prod.pianoml.org]     # Caddy redirects permanently to site_host
   api_host: api.pianoml.org
   ```
   then `ansible-playbook deploy.yml $VAULT -e only=prod` (Caddy reloads and gets the certificates).
5. Rollback: point the DNS back to Google (Cloud Run is untouched); writes made here in between are lost.

# Ansible: poney.pianoml.org

The host runs two PianoML environments behind one edge Caddy:

| Environment | Images      | Site              | API                   | Directory              |
|-------------|-------------|-------------------|-----------------------|------------------------|
| prod        | `:main`     | prod.pianoml.org  | api.prod.pianoml.org  | `/opt/pianoml/prod`    |
| staging     | `:develop`  | poney.pianoml.org | api.poney.pianoml.org | `/opt/pianoml/staging` |

- Each environment is the root `docker-compose.yaml` with its own `.env` and Postgres (`data/postgres`).
- PDF and image imports (OMR) run in each environment's `worker` service: the backend image with
  `--watch-workloads`, polling for PENDING workloads (`workload.launcher=queue` in the `poney` profile). On
  Google Cloud the backend starts the Cloud Run job instead (`workload.launcher` unset: `cloud-run`).
- The edge stack (`deploy/edge`, in `/opt/pianoml/edge`) holds ports 80/443 and the Let's Encrypt
  certificates (`data/tls`). It proxies to `pianoml-<env>-frontend` / `pianoml-<env>-backend` on the shared
  `pianoml-edge` network.
- Other services on the host plug into the same Caddy without changes here: their deployment drops a site file in
  `/opt/pianoml/edge/caddy/sites/<name>.caddy` (the Caddyfile imports `sites/*.caddy`), puts its container on
  `pianoml-edge`, validates and reloads Caddy. This playbook creates the directory and never writes into it.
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

## Database backups

`deploy.yml` also installs nightly backups of prod (role `backup`, settings in its `defaults/main.yml`):
`pianoml-backup.timer` runs `/usr/local/sbin/pianoml-backup` around 03:30.

1. `pg_dump` (custom format) of the environment's database.
2. Checks, before the dump counts as a backup: `pg_restore` reads it; it is at least half the size of the last
   good dump; restored into a throwaway Postgres, its scores and users are at least 90% of the last good dump's.
   A dump that fails goes to `failed/` with its log (last 10 kept) and never enters the rotation.
3. A good dump is encrypted (GPG, AES256) into `daily/`. The first good dump of an ISO week is linked into
   `weekly/`, the first of a month into `monthly/`.
4. Each tier keeps its newest good backups: 7 daily, 4 weekly, 12 monthly. Failed nights are never counted,
   so a run of bad dumps cannot push a good backup out.
5. `daily/`, `weekly/` and `monthly/` are mirrored to the Online.net Dedibackup FTP space (`/pianoml`). The
   server offers no TLS: the files are encrypted, and the upload is skipped if the local `daily/` is empty
   (the mirror would empty the remote copy).

Local backups: `/var/backups/pianoml/<env>/`. Secrets in the vault: `vault_backup_ftp_password`, and
`vault_backup_passphrase`, needed to decrypt any backup: keep it in a password manager too.

```sh
systemctl start pianoml-backup.service           # run now
journalctl -u pianoml-backup.service              # what happened
gpg --batch --pinentry-mode loopback --passphrase-file /etc/pianoml/backup.passphrase \
  -d prod-YYYYMMDD-HHMMSS.dump.gpg > prod.dump      # then pg_restore --no-owner --no-privileges -d <db> prod.dump
```

No alerting yet: check `systemctl status pianoml-backup.service` (failed after a bad night).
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

## Sitemaps

`deploy.yml` also installs the nightly sitemaps (role `sitemap`, environments in `sitemap_envs`):
`pianoml-sitemap.timer` runs `/usr/local/sbin/pianoml-sitemap` around 04:15, and once at deploy when none exist yet.

- `frontend/scripts/generate-sitemap.js` (copied to `/opt/pianoml/sitemap-generator` with `angular.json` and the
  blog posts) runs in a throwaway `node` container on the `pianoml-edge` network, reading the environment's
  backend directly (`http://pianoml-<env>-backend:8080`).
- It writes to `/opt/pianoml/sitemaps/<env>.new`, swapped in whole on success; a failed run (API error, no
  scores) keeps the previous sitemaps.
- The edge Caddy serves `/sitemap.xml` and `/sitemap-*.xml(.gz)` from there when present, else the frontend's
  built-in copy (`frontend/src/sitemap.xml`). CI no longer generates sitemaps.

```sh
systemctl start pianoml-sitemap.service    # rebuild now
journalctl -u pianoml-sitemap.service       # what happened
```

## Automatic deploys

`pianoml-autodeploy.timer` (role `autodeploy`, environments in `autodeploy_envs`) checks every 2 minutes for new
images: staging follows `:develop`, prod follows `:main`. So a merge into `develop` reaches poney.pianoml.org, and a
merged release PR reaches pianoml.org, a few minutes after CI pushes the images.

- Only the app services (frontend, backend, worker) are updated: `docker compose pull`, then `up -d` for those whose
  container is not on the image the tag points to; the backend must report it started within 5 minutes; unused
  images are removed. The backend restarts, so its API is unavailable for about 15 seconds.
- Postgres, the edge Caddy and every configuration change (compose file, `.env`, `postgresql.conf`, Caddyfile, roles)
  still need `ansible-playbook deploy.yml`.
- No inbound access and no secret in GitHub: the host pulls public images from GHCR.
- After each check, the digests each environment runs are written to `/opt/pianoml/status/<env>.json` (once a new
  backend has started), served at `https://<site>/.well-known/pianoml-deployed.json`: the acceptance workflow waits
  for staging to run the images of the build it tests.

```sh
journalctl -u pianoml-autodeploy.service            # what was deployed, when
DRY_RUN=1 /usr/local/sbin/pianoml-autodeploy        # what it would deploy now
systemctl stop pianoml-autodeploy.timer             # pause (until the next deploy.yml); for good: autodeploy_envs: []
```

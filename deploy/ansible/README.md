# Ansible: poney.pianoml.org

The host has no sudo: Ansible connects as `root` with an SSH key (`inventory.yml`).

```sh
cd deploy/ansible
ansible-galaxy collection install -r requirements.yml

# Equip a fresh Debian 13 host: upgrades, unattended security updates, key-only SSH, nftables firewall
# (22, 80, 443 in), Docker + compose plugin from download.docker.com, log rotation, weekly image prune.
ansible-playbook site.yml

# Deploy PianoML: docker-compose.yaml, deploy/Caddyfile and deploy/postgres-init to /opt/pianoml, .env from
# group_vars/poney, ./data directories, then pull the images
# (pianoml_image_tag: develop or main) and start the stack.
ansible-playbook deploy.yml --vault-password-file ~/.ansible/pianoml-vault-pass
```

Secrets (ACME email, database password, JWT secret, Resend, YouTube and R2 keys) are in
`group_vars/poney/vault.yml`, encrypted with Ansible Vault (the variables are listed in `vault.example.yml`).
The vault password is kept out of the repository, in `~/.ansible/pianoml-vault-pass` (mode 600); share it
through a password manager.

```sh
ansible-vault edit group_vars/poney/vault.yml --vault-password-file ~/.ansible/pianoml-vault-pass
```

The DNS of `pianoml_site_host` and `pianoml_api_host` (`group_vars/poney/vars.yml`) must point to the host,
or Caddy cannot get certificates.

The firewall only filters traffic to the host: ports published by containers bypass it (Docker forwards them),
so only Caddy publishes ports in `docker-compose.yaml`.

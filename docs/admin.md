# Agent key administration

An optional page at `/admin/` lists, registers, rotates and revokes agent credentials without restarting the dashboard. It is disabled, and `/admin` returns 404, unless `MONITOR_ADMIN_USER` and `MONITOR_ADMIN_PASS` are set. Available from v1.1.0.

## Credentials and access

Set both variables or neither, in the dashboard's protected environment file. Both must differ from the dashboard values, the username cannot contain a colon, and the password needs at least 16 characters. In that file `#` starts a comment, so do not use it in a value.

The roles are separate: administrator credentials do not open the dashboard, and dashboard or agent credentials do not open `/admin`. `ALLOW_UNAUTHENTICATED` never applies to `/admin`.

Use HTTPS for any remote access: otherwise the administrator password and new agent tokens cross the network unencrypted. Basic authentication has no logout. How long a browser keeps the credentials, including across closed tabs, windows or restored sessions, depends on the browser and its settings; use a dedicated or private browser profile on shared machines. See [security status](security-review.md).

## Operations

Open `https://<DASHBOARD_HOST>/admin/`.

- **Register:** enter the identity, which must equal the agent's `SERVER_NAME`. Set the displayed token as that agent's `DASHBOARD_AGENT_TOKEN`.
- **Rotate:** the old token stops working immediately, with no overlap. Reports fail until the agent has the new token.
- **Revoke:** removes the identity and its last report from the dashboard. `LOCAL_SERVER_NAME` reporting is local and unaffected.

A token is shown once and only its SHA-256 hash is stored. If it is lost, including because the response never arrived, rotate again. Each successful change writes a JSON line with `"event":"agent_credential_change"`, time, administrator, operation and identity to standard output (journald or `docker compose logs`); retention is whatever those keep. API details are in the [HTTP API reference](api.md#administrative-routes).

## Persistence

The registry format is unchanged, so existing agent tokens keep working. Updates write a temporary file beside the registry, sync it, and rename it over the registry. Therefore:

- The registry **file** must be owned by the dashboard service account, with no group or other permissions. This is checked at startup, with or without administration.
- The registry's **directory** must be writable by that account, owned by it (or root), and not writable by group or others. Otherwise the page is list-only and monitoring continues.
- A single bind-mounted file cannot be replaced; mount a directory.
- If saving fails before the rename, nothing changes. If only the directory sync fails after it, the change is active and the response warns that durability is unconfirmed; check the host storage.
- If the file was edited by hand since startup, updates are refused until the dashboard restarts.
- Run one dashboard process per registry.

## Migration

### Native installations

`/etc/cloudtop-monitor/agents.json` works as is when the dashboard runs as root, as in the supplied systemd unit, and the file is owned by root. For a service account, stop the dashboard, **move** (do not copy) the registry to a directory that account owns (mode 0700), make the account the file's owner, and update `AGENT_CREDENTIALS_FILE`.

### Container installations

The registry moves from `deploy/config/agents.json` to `deploy/data/agents.json`, and the old one is emptied **before** the administrative deployment starts. Starting without `compose.admin.yaml` afterwards accepts no agent tokens instead of reviving revoked ones.

From the checkout, add the two administrator variables to `deploy/config/env`, build or pull an image that includes administration, then:

```sh
docker compose stop
image="$(docker compose -f compose.yaml -f compose.admin.yaml config --images)"
docker run --rm --network none --user 0:0 --entrypoint node \
  -v "$PWD/deploy:/deploy" \
  -v "$PWD/scripts/migrate-registry.js:/app/scripts/migrate-registry.js:ro" \
  "$image" /app/scripts/migrate-registry.js /deploy
```

The script keeps a protected copy at `deploy/config/agents.json.pre-admin`, creates `deploy/data` (owner 10001, mode 0700), copies the registry, verifies the copy, and only then replaces the old registry with `[]`. It refuses to overwrite a destination or backup that differs from the old registry, so running it again cannot replace the live registry. An interrupted run can be repeated.

Continue only after it reports `Migrated`:

```sh
grep -q '^COMPOSE_FILE=' .env 2>/dev/null ||
  echo 'COMPOSE_FILE=compose.yaml:compose.admin.yaml' >> .env
docker compose up -d
```

`COMPOSE_FILE` keeps the override active for later `docker compose` commands. If `.env` already sets it, the command above leaves it unchanged: append `:compose.admin.yaml` to that value **before** running `docker compose up -d`. Starting the override without migrating fails, because the registry is missing. Delete the `.pre-admin` copy once you no longer need it.

The container stays nonroot with a read-only root filesystem, no capabilities and no-new-privileges; only `deploy/data` is writable.

## Backup and recovery

- Back up `agents.json` (`sudo cp deploy/data/agents.json <PROTECTED_BACKUP>` for containers). The file is always complete, so it can be copied while running. Keep backups protected: whoever can edit the registry can grant reporting access.
- **Restoring a backup revives tokens revoked or replaced after it was made.** This includes `agents.json.pre-admin`. Stop the dashboard, restore with mode 0600 and the service owner (`sudo install -o 10001 -g 10001 -m 0600 <PROTECTED_BACKUP> deploy/data/agents.json` for containers), start it, then revoke or rotate as needed.
- A missing or invalid registry stops startup. Restore it, or start from `[]` and issue new tokens.
- Temporary `.agents.json.tmp-*` files left by a crash contain only hashes and can be deleted.

## Rollback

**Earlier image:** change only the image and keep the override. Earlier versions read the current registry; `/admin` is simply unavailable.

**Leaving the administrative deployment:** copy the *current* registry back and set the administrative one aside, so that neither can be revived later:

```sh
docker compose stop &&
sudo install -o 10001 -g 10001 -m 0600 deploy/data/agents.json deploy/config/agents.json &&
sudo mv deploy/data/agents.json deploy/data/agents.json.retired &&
{ [ ! -e deploy/config/agents.json.pre-admin ] ||
  sudo mv deploy/config/agents.json.pre-admin deploy/config/agents.json.pre-admin.retired; } &&
{ [ ! -f .env ] ||
  sed -i -e '/^COMPOSE_FILE=compose\.yaml:compose\.admin\.yaml$/d' \
         -e '/^COMPOSE_FILE=/s/:compose\.admin\.yaml//' .env; } &&
docker compose up -d
```

The `sed` command removes only the administrative override from `COMPOSE_FILE` in `.env`, keeping any other files listed there. If you select the override another way (a shell variable or `-f` options), remove it there too.

To enable administration again, run the migration again.

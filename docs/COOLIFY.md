# Deploying Overmark on Coolify

Coolify deploys Overmark from this repository using
[`docker-compose.coolify.yml`](../docker-compose.coolify.yml). Coolify generates the database
password, the auth secret and the public URL, so there are no environment variables to fill in.

> **Status:** the image `ghcr.io/overmark-io/overmark` is **not published yet**, so a deploy
> fails at the image pull until the first release is tagged. This guide describes the setup for
> once it is.

## Steps

1. In your project, click **+ New** → **Public Repository**.
2. Paste `https://github.com/overmark-io/overmark` and click **Check Repository**.
3. Set **Build Pack** to **Docker Compose**. Leave **Base Directory** as `/` and set
   **Docker Compose Location** to `/docker-compose.coolify.yml`. Save.
4. Under **Domains**, set the domain for the `overmark` service, including the internal port:
   `https://feedback.example.com:3000`. (If you skip this step, Coolify generates a domain from
   your wildcard domain.) The `:3000` only tells the proxy which container port to use; people
   still visit `https://feedback.example.com`.
5. Click **Deploy**.
6. When `overmark` shows as healthy, open the domain and sign up **immediately**. Without SMTP
   the first person to sign up becomes the instance admin, whoever they are: until you have
   signed up, anyone who reaches the domain can take the role. With SMTP set (below), the role
   goes to the first account that confirms its address by email, and you can also pin it to
   your address with `INSTANCE_ADMIN_EMAIL`.

## What Coolify generates

| In the compose file            | Becomes                                            |
| ------------------------------ | -------------------------------------------------- |
| `SERVICE_FQDN_OVERMARK_3000`   | The domain, routed by Coolify's proxy to port 3000 |
| `SERVICE_URL_OVERMARK`         | `PUBLIC_URL`                                       |
| `SERVICE_PASSWORD_POSTGRES`    | The Postgres password, used in `DATABASE_URL`      |
| `SERVICE_BASE64_64_AUTHSECRET` | `AUTH_SECRET` (64 random characters)               |

The generated values persist across deployments and appear under **Environment Variables**.
Database data is stored in the `overmark-postgres-data` volume, screenshots in the
`overmark-data` volume (mounted at `/data`). Coolify keeps both across redeploys.

Email is off until you set `SMTP_HOST` and `SMTP_FROM` (and usually `SMTP_USER`,
`SMTP_PASSWORD`, `SMTP_PORT`) under **Environment Variables** and redeploy; see
[SELF-HOSTING.md](../SELF-HOSTING.md#environment-variables). If you signed up as instance admin
before turning email on, use "forgot password" once with your address afterwards: that confirms
it (the server logs a warning until you do).

### Use S3 or R2 instead

To keep screenshots in a bucket instead of the `overmark-data` volume, set `S3_BUCKET`,
`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and, for anything but AWS, `S3_ENDPOINT` (Cloudflare
R2: `https://<account-id>.r2.cloudflarestorage.com` with `S3_REGION=auto`; MinIO: also
`S3_FORCE_PATH_STYLE=true`) under **Environment Variables**, then redeploy. The healthcheck
stays green even if the bucket is unreachable; look for `"storage":"ok"` in
`https://<your domain>/api/health` and for the storage section of the instance settings. See
[SELF-HOSTING.md](../SELF-HOSTING.md#screenshots-and-storage). Files already in the volume are
not moved.

## Upgrades

Under **Environment Variables**, set `OVERMARK_VERSION` to a release tag such as `v0.1.0`
(default `latest`), then click **Redeploy**. Migrations run automatically on start.

## Backups

Data is in the `postgres` service and the `overmark-data` volume (screenshots; or your bucket
when you use S3). Dump the database from a shell on the server (find the container name in
Coolify or with `docker ps`):

```sh
docker exec -t <postgres-container> pg_dump -U overmark -d overmark -Fc > overmark-$(date +%F).dump
```

Archive the screenshots volume (Coolify prefixes volume names; find it with
`docker volume ls | grep overmark-data`):

```sh
docker run --rm -v <prefix>_overmark-data:/data -v "$PWD":/b alpine tar czf /b/overmark-data.tgz -C /data .
```

See [SELF-HOSTING.md](../SELF-HOSTING.md#backups) for restoring.

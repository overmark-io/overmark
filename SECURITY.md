# Security policy

## Reporting a vulnerability

Please don't open a public issue for a security problem.

Report it privately through GitHub: on the repository's **Security** tab, click **Report a
vulnerability**.

Include what you found, how to reproduce it, which version (the `version` in
`https://<your instance>/api/health`) and what an attacker could do with it. A proof of concept
helps; a working exploit against someone else's instance doesn't.


I'll try to answer within a few working days; this is a small project, so that is a goal, not a
guarantee. I'll keep you posted while I fix it, agree a
disclosure date with you, and credit you in the release notes unless you'd rather not be named.

## Supported versions

Only the latest release receives security fixes. Back up first. For Compose, update any pinned `OVERMARK_VERSION` before `docker compose pull && docker compose up -d`; migrations run on start. See SELF-HOSTING.md or docs/COOLIFY.md for your deployment.

## What's in scope

- The server, the dashboard and the widget in this repository.
- The Docker image `ghcr.io/overmark-io/overmark` and the compose files.

Of particular interest: anything that lets one organization, project or guest see or change
another's data; ways around the widget's allowed-domain check; script running from comment text,
names or console logs; SSRF through webhooks or S3 settings; ways to take the instance admin role
on an instance that already has one.

## Out of scope

- Instances you don't run, unless the owner has agreed to testing.
- Taking the instance admin role on a fresh instance before its operator signs up. This is a known
  property of first-run setup and is documented in SELF-HOSTING.md.
- Rate-limit totals on deployments with several app containers: limits are kept in memory per
  process, as docs/api.md says.
- Missing headers on responses that a proxy in front of Overmark was told to change.
- Prompt injection through comment text into a coding agent. Comments are untrusted input by
  design (docs/mcp.md explains why and what to do). A way for comment text to escape that, for
  example into tool arguments the server trusts, is in scope.

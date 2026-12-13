#!/bin/sh
# Overmark installer for plain Docker. Writes .env next to docker-compose.yml with generated
# secrets, then tells you what to run. It does not start anything and never uses sudo.
#
#   sh install.sh
#   sh install.sh --domain feedback.example.com --email you@example.com
#   DOMAIN=feedback.example.com ADMIN_EMAIL=you@example.com sh install.sh
#
# Options:
#   --domain DOMAIN     hostname Overmark will be served on (DNS must point at this server)
#   --email EMAIL       admin email: Let's Encrypt notices, and the account to sign up with first
#   --version TAG       image tag to run (default: latest)
#   --dir DIR           where to write .env (default: current directory)
#   -h, --help          show this help

set -eu

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
}

die() {
  printf 'Error: %s\n' "$1" >&2
  exit 1
}

domain=${DOMAIN:-}
email=${ADMIN_EMAIL:-}
version=${OVERMARK_VERSION:-latest}
dir=.

while [ $# -gt 0 ]; do
  case $1 in
    --domain) [ $# -ge 2 ] || die "--domain needs a value"; domain=$2; shift 2 ;;
    --domain=*) domain=${1#*=}; shift ;;
    --email) [ $# -ge 2 ] || die "--email needs a value"; email=$2; shift 2 ;;
    --email=*) email=${1#*=}; shift ;;
    --version) [ $# -ge 2 ] || die "--version needs a value"; version=$2; shift 2 ;;
    --version=*) version=${1#*=}; shift ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a value"; dir=$2; shift 2 ;;
    --dir=*) dir=${1#*=}; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

env_file="$dir/.env"

[ -d "$dir" ] || die "$dir is not a directory"
if [ -e "$env_file" ]; then
  die "$env_file already exists. Overmark is probably installed here already; edit that file, or move it away to start over (its secrets protect your existing data)."
fi
command -v openssl >/dev/null 2>&1 || die "openssl is required to generate secrets"

# Read a value from the terminal when it wasn't given as a flag or env var. Uses /dev/tty when
# stdin is a pipe (curl ... | sh).
ask() {
  prompt=$1
  if [ -t 0 ]; then
    printf '%s: ' "$prompt" >&2
    IFS= read -r answer || answer=
  elif { : </dev/tty; } 2>/dev/null; then
    printf '%s: ' "$prompt" >/dev/tty
    IFS= read -r answer </dev/tty || answer=
  else
    die "$prompt was not given and there is no terminal to ask on; pass it as a flag (see --help)"
  fi
  printf '%s' "$answer"
}

valid_domain() {
  case $1 in
    '' | *[!A-Za-z0-9.-]* | .* | *. | *..* | -* ) return 1 ;;
    *.*) return 0 ;;
    *) return 1 ;;
  esac
}

valid_email() {
  case $1 in
    *[[:space:]]* | *@*@* ) return 1 ;;
    ?*@?*.?*) return 0 ;;
    *) return 1 ;;
  esac
}

# Accept a pasted URL and keep just the hostname.
strip_url() {
  v=${1#http://}
  v=${v#https://}
  printf '%s' "${v%%/*}"
}

[ -n "$domain" ] || domain=$(ask "Domain for Overmark (e.g. feedback.example.com)")
domain=$(strip_url "$domain")
valid_domain "$domain" || die "'$domain' is not a valid domain name, e.g. feedback.example.com"

[ -n "$email" ] || email=$(ask "Admin email (TLS certificate notices; sign up with it first)")
valid_email "$email" || die "'$email' is not a valid email address"

case $version in
  '' | *[!A-Za-z0-9._-]*) die "'$version' is not a valid image tag" ;;
esac

auth_secret=$(openssl rand -base64 48 | tr -d '\n')
# Hex so it is safe inside the DATABASE_URL compose builds from it.
postgres_password=$(openssl rand -hex 24)

umask 077
cat >"$env_file" <<EOF
# Written by install.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ). See .env.example for every option.
# Keep this file private and back it up: AUTH_SECRET and POSTGRES_PASSWORD protect your data.

DOMAIN=$domain
ADMIN_EMAIL=$email
OVERMARK_VERSION=$version

AUTH_SECRET=$auth_secret
POSTGRES_PASSWORD=$postgres_password
EOF

cat <<EOF
Wrote $env_file (readable only by you).

Next:
  1. Point the DNS record for $domain at this server, and open ports 80 and 443.
  2. Start Overmark from the directory with docker-compose.yml and Caddyfile:

       docker compose up -d

  3. Open https://$domain right away and create the first account with $email; it becomes
     the instance admin. Email (SMTP) is not configured, so nothing proves that whoever signs up
     with $email owns it: until you have signed up, anyone who knows the address can take the
     role. With SMTP_HOST and SMTP_FROM set in $env_file, the role waits until the address is
     confirmed by email.
EOF

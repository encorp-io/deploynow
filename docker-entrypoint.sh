#!/bin/sh
set -e

# ── Validate required env vars ────────────────────────────────────────────────
if [ -z "$AUTH_SECRET" ] || [ "$AUTH_SECRET" = "build-placeholder-replaced-at-runtime" ]; then
  echo "[deployer] ERROR: AUTH_SECRET is not set."
  echo "[deployer]        Generate one with: openssl rand -base64 32"
  exit 1
fi

# ── Database migrations ───────────────────────────────────────────────────────
# Versioned migrations (prisma/migrations). The database is copied to
# /data/db-backups/ before any pending migration runs. See docs/upgrading.md.
echo "[deployer] Running database migrations..."
DATABASE_URL="${DATABASE_URL:-file:/data/deployer.db}" node prisma/migrate.cjs

# ── Seed initial admin user (first boot only) ─────────────────────────────────
echo "[deployer] Checking for initial admin user..."
DATABASE_URL="${DATABASE_URL:-file:/data/deployer.db}" \
  node -e "
const { createPrismaClient } = require('./prisma/client.cjs');
const bcrypt = require('bcryptjs');
const prisma = createPrismaClient();

async function seed() {
  const count = await prisma.user.count();
  if (count === 0) {
    const adminEmail = process.env.ADMIN_EMAIL || 'admin@example.com';
    const adminPass  = process.env.ADMIN_PASSWORD;

    if (!adminPass) {
      console.error('[deployer] ERROR: ADMIN_PASSWORD env var is required on first boot.');
      process.exit(1);
    }
    if (adminPass.length < 12) {
      console.error('[deployer] ERROR: ADMIN_PASSWORD must be at least 12 characters.');
      process.exit(1);
    }

    const hash = await bcrypt.hash(adminPass, 12);
    await prisma.user.create({
      data: { email: adminEmail, name: 'Admin', password: hash, role: 'owner' }
    });
    console.log('[deployer] Owner account created: ' + adminEmail);
  } else {
    console.log('[deployer] Users exist — skipping user seed');
    if (process.env.ADMIN_PASSWORD) {
      console.warn('[deployer] WARNING: ADMIN_PASSWORD is still set but is only read on the first start, so it is ignored.');
      console.warn('[deployer]          Remove it from the .env next to docker-compose.yml and run docker compose up -d:');
      console.warn('[deployer]          until then anyone who can run docker inspect on this container can read it.');
    }
  }

  // Seed settings. GitHub credentials can come from env so onboarding can skip that step.
  // v2 connects to Docker directly; PORTAINER_* variables are no longer used.
  const githubUser  = process.env.GITHUB_USER  || '';
  const githubToken = process.env.GITHUB_TOKEN || '';
  if (process.env.PORTAINER_URL || process.env.PORTAINER_API_KEY) {
    console.log('[deployer] Note: PORTAINER_URL / PORTAINER_API_KEY are ignored in v2. Mount /var/run/docker.sock or add an SSH endpoint instead.');
  }

  function encrypt(plaintext) {
    if (!plaintext) return '';
    const crypto = require('crypto');
    const key = crypto.pbkdf2Sync(process.env.AUTH_SECRET, 'encorp-deployer-secrets-v1', 100000, 32, 'sha256');
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  }

  const settings = await prisma.settings.findUnique({ where: { id: 'singleton' } });
  if (!settings) {
    await prisma.settings.create({
      data: { id: 'singleton', githubUser, githubToken: encrypt(githubToken), pollingInterval: 60, autoUpdateLatest: false, schemaVersion: 2,
        // 2FA is optional unless REQUIRE_2FA=true; owners can require it later under Settings → Security
        require2faForAdmins: /^(1|true|yes|on)$/i.test(process.env.REQUIRE_2FA || '') }
    });
    console.log('[deployer] Settings created' + (githubToken ? ' with GitHub token from env' : ''));
  } else {
    const updates = {};
    if (githubUser && !settings.githubUser) updates.githubUser = githubUser;
    if (githubToken && !settings.githubToken) updates.githubToken = encrypt(githubToken);
    if (Object.keys(updates).length > 0) {
      await prisma.settings.update({ where: { id: 'singleton' }, data: updates });
      console.log('[deployer] Settings updated from env vars: ' + Object.keys(updates).join(', '));
    }
  }
  await prisma.\$disconnect();
}
seed().catch(e => { console.error(e.message); process.exit(1); });
"

# The first-start password has done its job: keep it out of nginx's and Next.js's environment
unset ADMIN_PASSWORD

# ── Docker socket check ───────────────────────────────────────────────────────
if [ -S /var/run/docker.sock ]; then
  if [ -r /var/run/docker.sock ] && [ -w /var/run/docker.sock ]; then
    echo "[deployer] Docker socket is mounted and accessible"
  else
    echo "[deployer] WARNING: /var/run/docker.sock is mounted but not accessible to uid $(id -u)."
    echo "[deployer]          Add the socket's group with group_add (see docker-compose.yml): stat -c %g /var/run/docker.sock"
  fi
else
  echo "[deployer] Docker socket not mounted. Add remote machines over SSH or TLS in the UI."
fi

# ── TLS certificate setup ─────────────────────────────────────────────────────
#
# Priority order:
#   1. CERT_FILE / KEY_FILE env vars point to user-provided PEM files
#   2. /certs/cert.pem + /certs/key.pem (mounted volume with real cert)
#   3. Auto-generate a self-signed cert into /data/certs/ (persisted across restarts)
#
mkdir -p /data/certs

CERT_FILE="${CERT_FILE:-}"
KEY_FILE="${KEY_FILE:-}"

if [ -n "$CERT_FILE" ] && [ -n "$KEY_FILE" ]; then
  # ── User provided explicit paths via env vars ──────────────────────────────
  if [ ! -f "$CERT_FILE" ] || [ ! -f "$KEY_FILE" ]; then
    echo "[deployer] ERROR: CERT_FILE / KEY_FILE set but files not found:"
    echo "[deployer]   CERT_FILE=$CERT_FILE"
    echo "[deployer]   KEY_FILE=$KEY_FILE"
    exit 1
  fi
  echo "[deployer] Using certificate from CERT_FILE / KEY_FILE env vars"
  cp "$CERT_FILE" /data/certs/cert.pem
  cp "$KEY_FILE"  /data/certs/key.pem

elif [ -f "/certs/cert.pem" ] && [ -f "/certs/key.pem" ]; then
  # ── User mounted a real cert at /certs ────────────────────────────────────
  echo "[deployer] Using certificate from /certs volume mount"
  cp /certs/cert.pem /data/certs/cert.pem
  cp /certs/key.pem  /data/certs/key.pem

elif [ ! -f "/data/certs/cert.pem" ] || [ ! -f "/data/certs/key.pem" ]; then
  # ── Generate a self-signed certificate (first boot) ───────────────────────
  echo "[deployer] No certificate found — generating self-signed certificate..."

  # Build SAN list: always include localhost; optionally include custom hostname
  COMMON_NAME="${TLS_HOSTNAME:-encorp-deployer}"
  SAN="DNS:localhost,DNS:${COMMON_NAME},IP:127.0.0.1"

  cat > /tmp/ssl.cnf << EOF
[req]
default_bits       = 4096
default_md         = sha256
prompt             = no
distinguished_name = dn
x509_extensions    = v3_req

[dn]
CN = ${COMMON_NAME}
O  = Encorp Deployer
C  = US

[v3_req]
subjectAltName     = ${SAN}
keyUsage           = keyEncipherment, dataEncipherment, digitalSignature
extendedKeyUsage   = serverAuth
basicConstraints   = CA:FALSE
EOF

  openssl req -x509 \
    -newkey rsa:4096 \
    -keyout /data/certs/key.pem \
    -out    /data/certs/cert.pem \
    -days   3650 \
    -nodes \
    -config /tmp/ssl.cnf

  echo "[deployer] Self-signed certificate generated (valid 10 years)"
  echo "[deployer] To use a real certificate, mount it at /certs/cert.pem and /certs/key.pem"
  echo "[deployer] or set CERT_FILE and KEY_FILE environment variables."

else
  echo "[deployer] Reusing existing certificate from /data/certs"
fi

# Secure cert permissions
chmod 600 /data/certs/key.pem
chmod 644 /data/certs/cert.pem

# ── Settings nginx reads at start (/tmp/nginx-runtime.conf) ───────────────────
#
# Proxy secret: Traefik adds it as X-DeployNow-Proxy-Auth on the platform-domain
# route (see src/lib/platformDomain.ts), and nginx trusts X-Real-IP and
# X-Forwarded-Proto on :9080 only when it matches. Other containers on the proxy
# network can reach :9080 too, but they don't know it. Kept in /data so it
# survives restarts and self-updates; Next.js gets it from the environment.
if [ ! -s /data/proxy-secret ]; then
  (umask 077 && openssl rand -hex 32 > /data/proxy-secret)
fi
chmod 600 /data/proxy-secret
DEPLOYNOW_PROXY_SECRET="$(tr -cd '0-9a-f' < /data/proxy-secret)"
export DEPLOYNOW_PROXY_SECRET

# HSTS on :9444 only with a real certificate. A self-signed one (issuer = subject)
# would make the browser warning impossible to click past for a year.
CERT_HSTS=""
if [ "$(openssl x509 -in /data/certs/cert.pem -noout -issuer -nameopt RFC2253 | sed 's/^issuer=//')" != \
     "$(openssl x509 -in /data/certs/cert.pem -noout -subject -nameopt RFC2253 | sed 's/^subject=//')" ]; then
  CERT_HSTS="max-age=31536000"
fi

(umask 077 && cat > /tmp/nginx-runtime.conf << EOF
map \$http_x_deploynow_proxy_auth \$dn_from_proxy {
    default 0;
    "${DEPLOYNOW_PROXY_SECRET}" 1;
}
map \$server_port \$dn_cert_hsts {
    default "${CERT_HSTS}";
}
EOF
)

# ── Start nginx (SSL termination on :9444 → Next.js on :3001) ─────────────────
echo "[deployer] Starting nginx (HTTPS :9444)..."
nginx -c /app/nginx/nginx.conf &
NGINX_PID=$!

# ── Start Next.js (loopback only — not exposed outside the container) ─────────
echo "[deployer] Starting Next.js (internal :3001)..."
PORT=3001 HOSTNAME=127.0.0.1 node --max-http-header-size=131072 server.js &
NEXT_PID=$!

echo "[deployer] Encorp Deployer is running at https://0.0.0.0:9444"

# ── Signal forwarding — clean shutdown when Docker sends SIGTERM ──────────────
terminate() {
  echo "[deployer] Shutting down..."
  nginx -s quit   2>/dev/null || true
  kill "$NEXT_PID" 2>/dev/null || true
  wait "$NGINX_PID" "$NEXT_PID" 2>/dev/null || true
  exit 0
}
trap terminate TERM INT

# ── Wait — exit the container if either process dies ─────────────────────────
wait "$NGINX_PID" "$NEXT_PID"
EXIT_CODE=$?

echo "[deployer] A child process exited with code $EXIT_CODE — stopping container"
nginx -s quit   2>/dev/null || true
kill "$NEXT_PID" 2>/dev/null || true
exit "$EXIT_CODE"

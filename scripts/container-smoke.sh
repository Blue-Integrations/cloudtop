#!/usr/bin/env bash
set -Eeuo pipefail
image="${IMAGE:-cloudtop:ci}"
tmp="$(mktemp -d)"
tmp="$(realpath "$tmp")"
[[ -n "$tmp" && -d "$tmp" && "$tmp" == /* ]] || { echo "invalid fixture directory" >&2; exit 1; }
name="cloudtop-ci-$$"
failed_check=initialization
cleanup() {
  status=$?
  if (( status != 0 )); then
    echo "FAILED: $failed_check (exit $status)" >&2
    if docker inspect "$name" >/dev/null 2>&1; then
      echo 'Container state:' >&2
      docker inspect --format 'status={{.State.Status}} exit={{.State.ExitCode}} uid={{.Config.User}} readonly={{.HostConfig.ReadonlyRootfs}} capdrop={{json .HostConfig.CapDrop}} security={{json .HostConfig.SecurityOpt}}' "$name" >&2 || true
      echo 'Sanitized startup logs:' >&2
      docker logs "$name" 2>&1 | sed -E 's/(MONITOR_PASS|CLOUDTOP_HEALTH_PASS|Authorization: Bearer)[^[:space:]]*/\1=[REDACTED]/g' >&2 || true
    fi
  fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf "$tmp"
  exit "$status"
}
trap cleanup EXIT
check() { failed_check="$1"; }
wait_ready() {
  for _ in $(seq 1 30); do
    state="$(docker inspect --format '{{.State.Status}}' "$name" 2>/dev/null || true)"
    [[ "$state" == running ]] || return 1
    if curl --silent --no-show-error --fail --user 'ci-user:ci-dashboard-pass' "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}
token_a=ci-agent-alpha-token-0123456789abcdef
token_b=ci-agent-beta-token-0123456789abcdef
hash_a="$(printf %s "$token_a" | sha256sum | cut -d' ' -f1)"
hash_b="$(printf %s "$token_b" | sha256sum | cut -d' ' -f1)"
printf '[{"identity":"alpha","tokenHash":"%s"},{"identity":"beta","tokenHash":"%s"}]\n' "$hash_a" "$hash_b" > "$tmp/agents.json"
chmod 600 "$tmp/agents.json"
printf 'MONITOR_USER=ci-user\nMONITOR_PASS=ci-dashboard-pass\n' > "$tmp/env"
chmod 600 "$tmp/env"
chmod 700 "$tmp"
docker run --rm --user 0:0 --entrypoint /bin/sh -v "$tmp:/fixtures" "$image" -c 'chown 10001:10001 /fixtures/agents.json /fixtures/env && chmod 600 /fixtures/agents.json /fixtures/env && chmod 755 /fixtures'
docker run --rm --user 10001:10001 --entrypoint node -v "$tmp:/fixtures:ro" "$image" -e 'const fs=require("fs");fs.accessSync("/fixtures/agents.json",fs.constants.R_OK);fs.accessSync("/fixtures/env",fs.constants.R_OK)'
check 'missing credential configuration rejected'
if docker run --rm "$image" >/dev/null 2>&1; then echo 'missing configuration unexpectedly started' >&2; exit 1; fi
check 'invalid credential configuration rejected'
if docker run --rm -e MONITOR_USER=x "$image" >/dev/null 2>&1; then echo 'invalid configuration unexpectedly started' >&2; exit 1; fi
check 'restricted container startup'
docker run -d --name "$name" --read-only --tmpfs /tmp:rw,noexec,nosuid,size=16m,uid=10001,gid=10001,mode=1770 -v "$tmp:/run/cloudtop:ro" -v "$tmp/env:/etc/cloudtop-monitor/env:ro" --cap-drop ALL --security-opt no-new-privileges -p 127.0.0.1::3000 -e AGENT_CREDENTIALS_FILE=/run/cloudtop/agents.json -e CLOUDTOP_HEALTH_USER=health -e CLOUDTOP_HEALTH_PASS=health-secret "$image" >/dev/null
port="$(docker port "$name" 3000/tcp | sed 's/.*://')"
check 'bounded authenticated health readiness'
wait_ready || { echo 'container failed to become ready' >&2; exit 1; }
check 'runtime UID, GID, SNMP tools and security flags'
docker exec "$name" node -e "if(process.getuid()!==10001||process.getgid()!==10001)process.exit(1);for(const c of ['snmpget','snmpwalk'])require('child_process').execFileSync('which',[c])"
docker inspect --format '{{.HostConfig.ReadonlyRootfs}} {{json .HostConfig.CapDrop}} {{json .HostConfig.SecurityOpt}}' "$name" | grep -F 'true ["ALL"] ["no-new-privileges"]' >/dev/null
check 'unauthorized dashboard request rejected'
test "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")" = 401
check 'authenticated dashboard health endpoint'
curl -fsS -u 'ci-user:ci-dashboard-pass' "http://127.0.0.1:$port/api/health" >/dev/null
check 'authenticated dashboard page served'
page="$(curl -sS -u 'ci-user:ci-dashboard-pass' -w '\n%{http_code}' "http://127.0.0.1:$port/")"
test "${page##*$'\n'}" = 200
grep -F '<title>Cloudtop · Fleet Monitor</title>' <<<"$page" >/dev/null
report='{"name":"alpha","cpu":{"usagePercent":1},"memory":{"usedPercent":1},"disk":{"usedPercent":1},"load":{"load1":0,"load5":0,"load15":0},"uptime":{"seconds":1},"network":{"rx_sec":0,"tx_sec":0,"rx_bytes":0,"tx_bytes":0}}'
check 'authorized alpha agent report accepted'
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $token_a" -H 'Content-Type: application/json' -d "$report" "http://127.0.0.1:$port/api/report")" = 200
impersonate='{"name":"beta","cpu":{"usagePercent":1},"memory":{"usedPercent":1},"disk":{"usedPercent":1},"load":{"load1":0,"load5":0,"load15":0},"uptime":{"seconds":1},"network":{"rx_sec":0,"tx_sec":0,"rx_bytes":0,"tx_bytes":0}}'
check 'agent identity impersonation rejected'
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $token_a" -H 'Content-Type: application/json' -d "$impersonate" "http://127.0.0.1:$port/api/report")" = 403
check 'credential crossover rejected'
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $token_b" -H 'Content-Type: application/json' -d "$report" "http://127.0.0.1:$port/api/report")" = 403
check 'authenticated health-check script'
docker exec -e CLOUDTOP_HEALTH_USER=ci-user -e CLOUDTOP_HEALTH_PASS=ci-dashboard-pass "$name" node /app/deploy/healthcheck.js
check 'clean container shutdown'
docker stop -t 5 "$name" >/dev/null
check complete
echo 'Container smoke test passed'

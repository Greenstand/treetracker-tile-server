#!/usr/bin/env bash
# The end-to-end checks of the tile server: the image of the tile server
# against a real PostGIS with the seed e2e/seed.sql, on the 2 paths of
# production:
#   1. the server reads the database directly;
#   2. the server reads through pgpool with its query cache on (production
#      reaches its read replica through pgpool), 2 times with a new server,
#      so that the second time pgpool answers from its cache.
# For each path, e2e/check.js requests real tiles of each map mode from the
# running server and checks the PNG and the UTF grid.
#
# The images of the database and of pgpool are pinned by digest. PostgreSQL 17
# and PostGIS 3.5 are the versions of production; pgpool 4.2.2 is the version
# of production.
#
# Usage: [E2E_LOG_DIR=<folder>] bash e2e/run.sh <image of the tile server>
# The CI workflow runs it with the image of the pull request. Each container
# and the network are removed at the end. The exit code is 0 when all checks
# pass. With E2E_LOG_DIR, the whole log of the server of each round goes to
# that folder (the password masked), for example to read the SQL of a tile.
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: bash e2e/run.sh <image of the tile server>" >&2
  exit 2
fi
image=$1
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

db_image='postgis/postgis:17-3.5-alpine@sha256:894f570c0cf0664ed5576a8fd5d5bfb8fb1b19d592885b686c3a88c8bd90c41f'
pool_image='pgpool/pgpool:4.2.2@sha256:e10a1bcbaab2e967c56d0af9ec5c21d225a8e9600bb70430692b2caa62cf8469'

# Unique names, so that 2 runs on one machine do not meet.
prefix="tile-e2e-$$"
net="${prefix}-net"
db="${prefix}-postgis"
pool="${prefix}-pgpool"
server="${prefix}-server"

# A new password for each run. check_log fails when the log of the server has
# it. Each log that a failed check prints has the password masked.
password=$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')

# The database address (host:port) of the running server.
server_db=""

pause() {
  sleep "$1"
}

cleanup() {
  docker rm -f -v "${server}" "${pool}" "${db}" > /dev/null 2>&1 || true
  docker network rm "${net}" > /dev/null 2>&1 || true
}
trap cleanup EXIT

# Prints the log of a container, with the password masked.
print_log() {
  echo "----- the log of $1 (the last 100 lines) -----"
  docker logs --tail 100 "$1" 2>&1 | sed "s/${password}/***/g"
  echo "----- end of the log of $1 -----"
}

# Prints the first 20 different error lines of the log of a container, with
# the password masked. The error of a failed probe is often far before the
# last 100 lines, because the server logs much for each later probe.
print_errors() {
  echo "----- the error lines of $1 (the first 20 different lines) -----"
  docker logs "$1" 2>&1 | sed "s/${password}/***/g" | grep -i 'error' |
    grep -v "severity: 'ERROR'" | awk '!seen[$0]++' | head -n 20 || true
  echo "----- end of the error lines of $1 -----"
}

# Starts the tile server on the database address $1 and waits for it.
start_server() {
  server_db=$1
  docker run -d --name "${server}" --network "${net}" \
    -e PORT=3000 \
    -e "DB_URL=postgresql://postgres:${password}@$1/postgres" \
    -e PG_POOL_SIZE=20 \
    -e CACHE_SIZE=10000 \
    -e CACHE_EXPIRE=60000 \
    -e MAXIMUM_ZOOM_LEVEL_USING_GLOBAL_DATASET=15 \
    -e MAXIMUM_ZOOM_LEVEL_HANDLING_ZOOM_TARGET=6 \
    -e MAXIMUM_ORGANIZATION_TREES=5 \
    "${image}" > /dev/null
  for _ in $(seq 1 60); do
    if docker exec "${server}" node -e '
      require("http").get("http://127.0.0.1:3000/", (res) => process.exit(res.statusCode === 200 ? 0 : 1))
        .on("error", () => process.exit(1));
    ' > /dev/null 2>&1; then
      return 0
    fi
    pause 1
  done
  echo "e2e: the tile server did not start" >&2
  print_log "${server}"
  return 1
}

# Runs the probes against the running server; prints the server log when a
# probe fails. $1 is the name of the round, $2 the name of its log file.
check() {
  echo "== $1"
  local result=0
  docker exec "${server}" node e2e/check.js http://127.0.0.1:3000 || result=$?
  if [[ -n "${E2E_LOG_DIR:-}" ]]; then
    mkdir -p "${E2E_LOG_DIR}"
    docker logs "${server}" 2>&1 | sed "s/${password}/***/g" > "${E2E_LOG_DIR}/$2.log"
  fi
  if ((result != 0)); then
    print_errors "${server}"
    print_log "${server}"
    return 1
  fi
}

# Checks the whole log of the server after the start and the probes: no line
# has the password, and the start line names the database by its address and
# name only. The probes of zoom 16 and higher make Mapnik open its own
# database connections, so their log lines are part of the check. It stops the
# server first, so that the log is complete; stop_server then removes it.
check_log() {
  local log found=0
  docker stop --time 10 "${server}" > /dev/null
  if ! log=$(docker logs "${server}" 2>&1); then
    # The text can be a part of the log before the error: print only its last
    # line, with the password masked.
    local last=${log##*$'\n'}
    echo "e2e: could not read the log of the server: ${last//"${password}"/***}" >&2
    return 1
  fi
  # grep exits with 0 for a match, 1 for no match, and 2 for an error.
  grep -aqF -- "${password}" <<< "${log}" || found=$?
  if ((found == 0)); then
    echo "e2e: the log of the server has the database password, in these lines (masked):" >&2
    grep -anF -- "${password}" <<< "${log}" | sed "s/${password}/***/g" | cut -c 1-200 | head -n 5 >&2 || true
    return 1
  fi
  if ((found != 1)); then
    echo "e2e: could not search the log of the server (grep exit ${found})" >&2
    return 1
  fi
  if ! grep -aqF -- "pool settings:db:${server_db}/postgres;" <<< "${log}"; then
    echo "e2e: the start line of the server does not name the database ${server_db}/postgres:" >&2
    grep -aF -- "pool settings:" <<< "${log}" | sed "s/${password}/***/g" | cut -c 1-200 | head -n 2 >&2 || true
    return 1
  fi
  echo "== the log of the server has no copy of the database password and names the database"
}

# Checks that the probes used both forms of an organization map: the server
# read the tree ids of "orga" (5 ids, MAXIMUM_ORGANIZATION_TREES), and kept
# the query text for "orgbig" (7 trees). The probes give the same tiles with
# either form, so only the log of the server shows which form ran.
check_organization_forms() {
  local log
  log=$(docker logs "${server}" 2>&1)
  if ! grep -q 'organization trees: 5 trees of 2 planters' <<< "${log}"; then
    echo "e2e: the organization map \"orga\" did not use its tree ids" >&2
    return 1
  fi
  if ! grep -q 'organization trees: more than 5 trees' <<< "${log}"; then
    echo "e2e: the organization map \"orgbig\" did not keep the query text" >&2
    return 1
  fi
  echo "== the organization maps used both forms (the tree ids, the query text)"
}

stop_server() {
  docker rm -f -v "${server}" > /dev/null
}

cleanup
docker network create "${net}" > /dev/null

# The statement log shows which statements reach the database through pgpool.
docker run -d --name "${db}" --network "${net}" -e POSTGRES_PASSWORD="${password}" "${db_image}" \
  -c log_statement=all > /dev/null
# The image first starts a temporary server for its init scripts, which
# listens only on the Unix socket. Ask over TCP, so that only the final
# server answers.
ready=0
for _ in $(seq 1 90); do
  if docker exec "${db}" psql -h 127.0.0.1 -U postgres -q -c 'SELECT postgis_version()' > /dev/null 2>&1; then
    ready=1
    break
  fi
  pause 2
done
if ((ready == 0)); then
  echo "e2e: the database did not start" >&2
  print_log "${db}"
  exit 1
fi
docker exec -i "${db}" psql -U postgres -q -v ON_ERROR_STOP=1 < "${here}/seed.sql"
docker exec "${db}" psql -U postgres -A -t -c 'SELECT version()' -c 'SELECT postgis_lib_version()'

docker run -d --name "${pool}" --network "${net}" --shm-size=256m \
  -e "PGPOOL_PARAMS_BACKEND_HOSTNAME0=${db}" \
  -e POSTGRES_USERNAME=postgres -e "POSTGRES_PASSWORD=${password}" \
  -e PGPOOL_PARAMS_MEMORY_CACHE_ENABLED=on -e PGPOOL_PARAMS_MEMQCACHE_METHOD=shmem \
  -e PGPOOL_PARAMS_SR_CHECK_USER=postgres \
  "${pool_image}" > /dev/null
started=0
for _ in $(seq 1 30); do
  if docker logs "${pool}" 2>&1 | grep -q 'pgpool-II successfully started'; then
    started=1
    break
  fi
  pause 1
done
if ((started == 0)); then
  echo "e2e: pgpool did not start" >&2
  print_log "${pool}"
  exit 1
fi

start_server "${db}:5432"
check "the server reads the database directly" server-direct
check_organization_forms
check_log
stop_server

# The number of lines of the database log.
db_log_lines() {
  docker logs "${db}" 2>&1 | wc -l
}

# The first line of each statement of the database log from line $1 on that
# pgpool can answer from its query cache: each statement but the ones with the
# hint of greenstand/sqls/noQueryCache.js, the session statements of pgpool
# (SET, DISCARD ALL), and the reads of pgpool in the system catalogs. Each
# line starts with "|", because many statements start with a line break.
cacheable_statements() {
  docker logs "${db}" 2>&1 | tail -n "+$1" |
    sed -nE 's/.*LOG:  (statement|execute [^:]*): */|/p' |
    grep -vE '^\|(/\*NO QUERY CACHE\*/|SET |DISCARD ALL|SELECT count\(\*\) FROM pg_|SELECT pg_)' || true
}

round_statements=()
for round in 1 2; do
  first_line=$(($(db_log_lines) + 1))
  start_server "${pool}:9999"
  check "the server reads through pgpool with its query cache on (round ${round})" "server-pgpool-${round}"
  check_log
  stop_server
  statements=$(cacheable_statements "${first_line}")
  round_statements+=("$(grep -c '^|' <<< "${statements}" || true)")
done

# Proof that round 2 got each answer that pgpool can cache from the query
# cache of round 1: no such statement reached the database in round 2. So the
# tiles of round 2 come from cached answers, and the checks above cover them.
# Round 1 must have sent such statements, else the proof says nothing.
echo "== the database got ${round_statements[0]} statements that pgpool can cache in round 1, ${round_statements[1]} in round 2"
if ((round_statements[0] == 0)); then
  echo "e2e: round 1 sent no statement that pgpool can cache" >&2
  exit 1
fi
if ((round_statements[1] != 0)); then
  echo "e2e: in round 2, these statements reached the database, not the query cache of pgpool:" >&2
  cut -c 1-100 <<< "${statements}" >&2
  exit 1
fi
echo "e2e: all checks passed"

#!/usr/bin/env bash

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "${script_dir}/.." && pwd)"
project_ref="${SUPABASE_PROJECT_ID:-}"
merged_commit=""
remediation=false
governed_bundle_deploy=false
transition_inputs=false
preflight_only=false
rollback_commit=""
functions=()
governed_functions=()
coordinator_args=()
config_file="${repo_root}/supabase/config.toml"
config_lock_dir="${config_file}.materialization.lock"
config_lock_held=false
config_backup=""
release_bake_backup=""

restore_tracked_inputs() {
  local status=$?
  if [[ -n "${release_bake_backup:-}" && -f "$release_bake_backup" ]]; then
    if cp "$release_bake_backup" "$release_bake_file"; then
      rm -f "$release_bake_backup"
    else
      echo "WARN deploy: could not restore ${release_bake_file}; the original is at ${release_bake_backup}" >&2
    fi
  fi
  if [[ -n "${config_backup:-}" && -f "$config_backup" ]]; then
    if cp "$config_backup" "$config_file"; then
      rm -f "$config_backup"
    else
      echo "WARN deploy: could not restore ${config_file}; the original is at ${config_backup}" >&2
    fi
  fi
  if [[ "$config_lock_held" == true ]]; then
    rmdir "$config_lock_dir"
    config_lock_held=false
  fi
  return "$status"
}

acquire_config_lock() {
  local attempt
  for ((attempt = 0; attempt < 600; attempt += 1)); do
    if mkdir "$config_lock_dir" 2>/dev/null; then
      config_lock_held=true
      return 0
    fi
    sleep 0.1
  done
  echo "FAIL deploy: timed out waiting for exclusive function config materialization; no action executed" >&2
  return 75
}

while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --function)
      [[ "$#" -ge 2 && -n "$2" ]] || { echo "FAIL deploy: --function requires a name" >&2; exit 2; }
      functions+=("$2")
      coordinator_args+=("--function" "$2")
      shift 2
      ;;
    --governed)
      # #4835 — a selected function that needs a governed bundle. The normal
      # lane deploys it after the digest preflight, watches it, and rolls it
      # back to --rollback-commit if the post-deploy watch fails.
      [[ "$#" -ge 2 && -n "$2" ]] || { echo "FAIL deploy: --governed requires a name" >&2; exit 2; }
      governed_functions+=("$2")
      shift 2
      ;;
    --rollback-commit)
      [[ "$#" -ge 2 && "$2" =~ ^[0-9a-f]{40}$ ]] || { echo "FAIL deploy: --rollback-commit requires a 40-hex commit" >&2; exit 2; }
      rollback_commit="$2"
      shift 2
      ;;
    --project-ref)
      [[ "$#" -ge 2 && -n "$2" ]] || { echo "FAIL deploy: --project-ref requires a value" >&2; exit 2; }
      project_ref="$2"
      shift 2
      ;;
    --merged-commit)
      [[ "$#" -ge 2 && -n "$2" ]] || { echo "FAIL deploy: --merged-commit requires a value" >&2; exit 2; }
      merged_commit="$2"
      coordinator_args+=("--merged-commit" "$2")
      shift 2
      ;;
    --issue-2241-remediation)
      remediation=true
      shift
      ;;
    --sites-input)
      # #2830 — MINGLA_SITES_SECURITY_JSON was the only governed bundle with no
      # input flag. All four brand-site-* functions declare it in
      # required_bundle_fields, so the normal lane refuses them
      # (governed_bundle_lane_required) and the governed lane had no way to
      # supply them: they were deployable through NO sanctioned path, and every
      # change to them reddened main. This closes that, mirroring --ad-input
      # and --delivery-input rather than inventing a sites-only escape.
      [[ "$#" -ge 2 && -n "$2" ]] || { echo "FAIL deploy: $1 requires a secure input path" >&2; exit 2; }
      coordinator_args+=("$1" "$2")
      governed_bundle_deploy=true
      shift 2
      ;;
    # #4847: --outreach-input supplies OUTREACH_CHANNEL_KEYS (PressOne and WhatsApp functions), like --google-input.
    --ad-input|--delivery-input|--google-input|--outreach-input)
      [[ "$#" -ge 2 && -n "$2" ]] || { echo "FAIL deploy: $1 requires a secure input path" >&2; exit 2; }
      coordinator_args+=("$1" "$2")
      governed_bundle_deploy=true
      shift 2
      ;;
    --delivery-v3-input|--delivery-v4-input)
      [[ "$#" -ge 2 && -n "$2" ]] || { echo "FAIL deploy: $1 requires a secure input path" >&2; exit 2; }
      coordinator_args+=("$1" "$2")
      transition_inputs=true
      shift 2
      ;;
    --preflight-only)
      # #3720 Wave 4 exact-main recovery. This performs every production
      # authority, live-name and selected-function readiness check but stops
      # before the mutating deploy boundary. It is a diagnostic/recovery lane,
      # never a way to bypass readiness.
      preflight_only=true
      shift
      ;;
    *)
      echo "FAIL deploy: unsupported argument $1" >&2
      exit 2
      ;;
  esac
done

[[ -n "$project_ref" ]] || { echo "FAIL deploy: explicit production project ref required" >&2; exit 2; }
[[ "${#functions[@]}" -gt 0 ]] || { echo "FAIL deploy: explicit --function selection required; deploy-all is forbidden" >&2; exit 2; }

for governed_name in "${governed_functions[@]+"${governed_functions[@]}"}"; do
  found=false
  for function_name in "${functions[@]}"; do
    [[ "$function_name" == "$governed_name" ]] && found=true
  done
  [[ "$found" == true ]] || { echo "FAIL deploy: --governed ${governed_name} is not a selected --function" >&2; exit 2; }
done

trap restore_tracked_inputs EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

node "${repo_root}/scripts/ops/verify-production-supabase-authority.mjs" \
  --mode=offline \
  --target-ref "$project_ref"

if [[ "$preflight_only" == true && ( "$remediation" == true || "$governed_bundle_deploy" == true ) ]]; then
  echo "FAIL deploy: --preflight-only is supported only by the normal selected-function lane" >&2
  exit 2
fi

if [[ "$remediation" == true ]]; then
  node "${repo_root}/scripts/secrets/reconcile-governed-secrets.mjs" \
    --project-ref "$project_ref" \
    "${coordinator_args[@]}"
  exit 0
fi

if [[ "$transition_inputs" == true ]]; then
  echo "FAIL deploy: delivery v3/v4 transition inputs require --issue-2241-remediation" >&2
  exit 2
fi

[[ -n "$merged_commit" ]] || { echo "FAIL deploy: --merged-commit is required" >&2; exit 2; }

if [[ "$governed_bundle_deploy" == true ]]; then
  # Not `exec`: #2241 relaxed this route's NORMAL-mode live-name parity so a
  # deploy is no longer refused for the approved migration band, and the
  # post-deploy fallback watch below is that relaxation's replacement
  # observation. `exec` would replace this shell and make it unreachable.
  node "${repo_root}/scripts/secrets/reconcile-governed-secrets.mjs" \
    --normal-governed-deploy \
    --project-ref "$project_ref" \
    "${coordinator_args[@]}"
  node "${repo_root}/scripts/secrets/postdeploy-governed-fallback-watch.mjs" \
    --project-ref "$project_ref"
  exit 0
fi

# #3186 — bake the release attestation INTO the bundle before it is built.
#
# `MINGLA_RELEASE_SHA` was declared optional and set by nobody: the runbook told
# a human to "embed the SHA" and no caller ever did, so production served
# `release_sha: "unattested"`, the Business app rejected 100% of Ari responses,
# and Ari was dead on every production build for nine days (#3185). A runbook
# sentence is not a setter.
#
# A file, not a secret: the constant travels with the bundle it describes and so
# cannot name a different commit than the one deployed, and it spends no slot
# against the founder-approved 91-name capacity target. This runs for EVERY
# deploy because the module is shared — whichever functions are being shipped,
# the ones that bundle it get a stamp describing exactly themselves.
release_bake_file="${repo_root}/supabase/functions/_shared/releaseAttestationBake.ts"
# Exactly 40 lowercase hex. The client's `RELEASE_SHA_RE` is `^[0-9a-f]{40}$`
# while the edge pattern tolerates 40-64, so a longer digest would pass the
# server and be rejected by every app — #3185 again, from the other end.
if [[ ! "$merged_commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "FAIL deploy: --merged-commit must be exactly 40 lowercase hex to bake MINGLA release attestation (got '${merged_commit}')" >&2
  exit 2
fi
if ! grep -q '^export const BAKED_RELEASE_SHA = ' "$release_bake_file"; then
  echo "FAIL deploy: release attestation bake target not found in ${release_bake_file}" >&2
  exit 2
fi
# #3217 — the bake rewrites a TRACKED source file, so put it back when this
# script exits, however it exits. On a CI runner the checkout is discarded and
# this is invisible; everywhere else (a hand deploy from a worktree, or
# scripts/ci/issue1456-edge-deploy-idempotency.test.mjs, which runs this script
# for real with a mocked `supabase`) the stamped SHA used to stay behind as an
# uncommitted change — and in the secret-budget lane it only stayed harmless
# because the Deno step asserting the committed sentinel happens to run first.
# `supabase functions deploy` reads the file during the command, so every
# deploy below still ships the baked bundle; restoring afterwards changes only
# what is left on disk.
release_bake_backup="$(mktemp "${TMPDIR:-/tmp}/mingla-release-bake.XXXXXX")"
cp "$release_bake_file" "$release_bake_backup"
# The value is a validated 40-hex literal, so it cannot carry sed metacharacters.
perl -pi -e "s{^export const BAKED_RELEASE_SHA = .*\$}{export const BAKED_RELEASE_SHA = \"${merged_commit}\";}" \
  "$release_bake_file"
if ! grep -q "^export const BAKED_RELEASE_SHA = \"${merged_commit}\";\$" "$release_bake_file"; then
  echo "FAIL deploy: release attestation bake did not take effect" >&2
  exit 2
fi
echo "PASS baked release attestation ${merged_commit}"

preflight_args=(
  --project-ref "$project_ref"
  --merged-commit "$merged_commit"
)
for function_name in "${functions[@]}"; do
  preflight_args+=(--function "$function_name")
done
node "${repo_root}/scripts/secrets/preflight-function-secret-readiness.mjs" \
  "${preflight_args[@]}"

if [[ "$preflight_only" == true ]]; then
  echo "PASS deploy: preflight-only; no edge mutation executed"
  exit 0
fi

# #3720 Wave 4 exact-main recovery. Readiness must load and verify the sealed
# committed function policy before this generated deploy input replaces
# supabase/config.toml. Materializing first made the policy loader compare the
# generated file with the committed bootstrap seal, so the wrapper failed
# before it could inspect live secret names. The generated config remains the
# sole input to the direct deploy loop and is restored by the EXIT trap.
acquire_config_lock
config_backup="$(mktemp "${TMPDIR:-/tmp}/mingla-function-config.XXXXXX")"
cp "$config_file" "$config_backup"
node "${repo_root}/.github/scripts/ci-discovery/function-policy.mjs" \
  --write-config "$config_file"

# #4599 — deploy one function. `--use-api` uploads the raw source, which
# Supabase caps at 5 MB (HTTP 413 "exceeds the maximum deployment size"); a
# retry can never clear that. On that answer only, bundle with Docker instead
# (no --use-api: the CLI builds an eszip locally, capped at 20 MB) in the same
# attempt. Extra args (e.g. --workdir) go before --use-api, as before. Sets
# fn_deploy_output (every attempt's output) and returns the final status.
fn_deploy_output=""
deploy_function() {
  local name="$1"
  shift
  local output status=0
  output=$(supabase functions deploy "$name" \
    --project-ref "$project_ref" \
    "$@" \
    --use-api 2>&1) || status=$?
  fn_deploy_output="$output"
  if [[ "$status" -ne 0 && "$output" == *'exceeds the maximum deployment size'* ]]; then
    echo "NOTE deploy: ${name} over the API source cap; bundled with Docker" >&2
    status=0
    output=$(supabase functions deploy "$name" \
      --project-ref "$project_ref" \
      "$@" 2>&1) || status=$?
    fn_deploy_output="${fn_deploy_output}"$'\n'"--- Docker bundle attempt ---"$'\n'"${output}"
  fi
  return "$status"
}

# #4599 / #4764 — a failed deploy prints Supabase's own output (it used to be
# captured and dropped, so the log said only "FAIL deploy") and is retried once
# after a short wait before the run fails. The exact 409 "deployment already
# exists" answer stays a success. The wait is settable for the wrapper tests.
deploy_retry_delay="${MINGLA_EDGE_DEPLOY_RETRY_DELAY_SECONDS:-20}"
if [[ ! "$deploy_retry_delay" =~ ^[0-9]+$ ]]; then
  echo "FAIL deploy: MINGLA_EDGE_DEPLOY_RETRY_DELAY_SECONDS must be a whole number of seconds" >&2
  exit 2
fi
for function_name in "${functions[@]}"; do
  deploy_attempt=1
  while true; do
    deploy_status=0
    deploy_function "$function_name" || deploy_status=$?
    deploy_output="$fn_deploy_output"
    if [[ "$deploy_status" -eq 0 || "$deploy_output" == *'unexpected deploy status 409: {"message":"deployment already exists"}'* ]]; then
      break
    fi
    echo "--- supabase functions deploy ${function_name} (attempt ${deploy_attempt}, status ${deploy_status}) ---" >&2
    printf '%s\n' "$deploy_output" >&2
    echo "--- end of supabase output ---" >&2
    if [[ "$deploy_attempt" -ge 2 ]]; then
      echo "FAIL deploy: function deployment failed for ${function_name}" >&2
      exit "$deploy_status"
    fi
    echo "RETRY deploy: ${function_name} failed; retrying once in ${deploy_retry_delay}s" >&2
    sleep "$deploy_retry_delay"
    deploy_attempt=$((deploy_attempt + 1))
  done
  echo "PASS deployed ${function_name}"
done

# #4835 — put the governed functions this run deployed back to the code at
# --rollback-commit. Runs while the generated config is still in place, so the
# rollback deploys with the same JWT policy. Any function it cannot restore is
# named; the caller exits red whatever happens here.
rollback_governed() {
  if [[ "${#governed_functions[@]}" -eq 0 ]]; then
    return 0
  fi
  if [[ -z "$rollback_commit" ]]; then
    echo "FAIL rollback: no --rollback-commit; governed function(s) NOT rolled back: ${governed_functions[*]}" >&2
    return 1
  fi
  local rollback_dir rollback_status=0
  rollback_dir="$(mktemp -d "${TMPDIR:-/tmp}/mingla-edge-rollback.XXXXXX")"
  if ! git -C "$repo_root" archive "$rollback_commit" supabase/functions | tar -x -C "$rollback_dir"; then
    echo "FAIL rollback: could not read ${rollback_commit}; governed function(s) NOT rolled back: ${governed_functions[*]}" >&2
    rm -rf "$rollback_dir"
    return 1
  fi
  cp "$config_file" "${rollback_dir}/supabase/config.toml"
  local rollback_bake="${rollback_dir}/supabase/functions/_shared/releaseAttestationBake.ts"
  if [[ -f "$rollback_bake" ]]; then
    perl -pi -e "s{^export const BAKED_RELEASE_SHA = .*\$}{export const BAKED_RELEASE_SHA = \"${rollback_commit}\";}" \
      "$rollback_bake"
  fi
  local function_name
  for function_name in "${governed_functions[@]}"; do
    if [[ ! -f "${rollback_dir}/supabase/functions/${function_name}/index.ts" ]]; then
      echo "FAIL rollback: ${function_name} did not exist at ${rollback_commit}; the new version stays live" >&2
      rollback_status=1
      continue
    fi
    if deploy_function "$function_name" --workdir "$rollback_dir"; then
      echo "ROLLBACK redeployed ${function_name} from ${rollback_commit}"
    else
      printf '%s\n' "$fn_deploy_output" >&2
      echo "FAIL rollback: redeploy of ${function_name} from ${rollback_commit} failed" >&2
      rollback_status=1
    fi
  done
  rm -rf "$rollback_dir"
  return "$rollback_status"
}

# #2241 replacement observation. Normal-mode live-name parity now ACCEPTS the
# approved two-name migration band instead of refusing the deploy, so the risk
# that strictness was holding — a function passing while it silently reads the
# OLD standalone copy — is watched rather than assumed away. The resolver emits
# `governed_ad_legacy_fallback` / `governed_ad_bundle_invalid` exactly when that
# happens; observing either fails this deploy job. It fails closed: no
# credential, no traffic, or an unreadable response is a failure, not a skip.
#
# #4835: when the watch fails, the governed functions this run deployed are
# redeployed from --rollback-commit, and the run is red either way.
set +e
node "${repo_root}/scripts/secrets/postdeploy-governed-fallback-watch.mjs" \
  --project-ref "$project_ref"
watch_status=$?
set -e
if [[ "$watch_status" -ne 0 ]]; then
  echo "FAIL deploy: post-deploy fallback watch failed (exit ${watch_status})" >&2
  if rollback_governed; then
    [[ "${#governed_functions[@]}" -gt 0 ]] && \
      echo "FAIL deploy: governed function(s) rolled back to ${rollback_commit}: ${governed_functions[*]}" >&2
  fi
  exit 1
fi

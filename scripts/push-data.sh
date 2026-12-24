#!/usr/bin/env bash
# Commit the named paths straight to main, then rebuild and deploy the API if data/ changed.
# Usage: scripts/push-data.sh "<commit message>" <pathspec>...   Needs GH_TOKEN with contents and actions write.
set -euo pipefail
message=$1
shift
git add -A -- "$@"
if git diff --cached --quiet; then
  echo "No changes to commit."
  exit 0
fi
data_changed=false
git diff --cached --quiet -- data || data_changed=true
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git commit -m "$message"
for attempt in 1 2 3; do
  # Other jobs also push to main. Later steps may have left uncommitted files.
  git pull --rebase --autostash origin main
  if git push origin HEAD:main; then
    # Pushes made with GITHUB_TOKEN do not trigger other workflows, so start the build explicitly.
    if [ "$data_changed" = true ]; then gh workflow run build-publish.yml --ref main -f dry_run=false; fi
    exit 0
  fi
  sleep $((attempt * 3))
done
exit 1

#!/bin/sh

set -eu

export GITHUB_TOKEN="$(pass Programming/GitHubToken | head -n 1)"

echo "Starting Worker"
nodejs dist/worker.js

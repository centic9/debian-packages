#!/bin/sh

set -eu

npm ci
npm run build

echo Starting Server
nodejs dist/server.js

#!/usr/bin/env bash
# Builds the APK. Needs the cores (scripts/core.sh), Node, JDK 17, the Android SDK and Gradle 8.7 (GRADLE, or on the PATH).
#   android/scripts/apk.sh assembleRelease [-Pemulator]
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/web.js
"${GRADLE:-gradle}" --console=plain "$@"

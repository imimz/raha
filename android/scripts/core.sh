#!/usr/bin/env bash
# Builds the two cores of the Android app: sing-box as a library (app/libs/core.aar) and Xray as a program (jniLibs).
# Needs Go, the Android SDK with NDK r28c, JDK 17, and gomobile + gobind of github.com/sagernet/gomobile v0.1.13 on the PATH.
#   XRAY_SRC=<Xray-core source> android/scripts/core.sh [arm64 arm amd64]
set -euo pipefail
cd "$(dirname "$0")/.."
targets=("$@"); [ $# -gt 0 ] || targets=(arm64 arm)
: "${ANDROID_NDK_HOME:?where the NDK is}"
tags=with_gvisor,with_quic,with_wireguard,with_utls,http2legacy,badlinkname,tfogo_checklinkname0
flags="-s -w -buildid= -checklinkname=0"

list=$(printf ',android/%s' "${targets[@]}")
mkdir -p app/libs
if [ -z "${ONLY_XRAY:-}" ]; then
  (cd core && gomobile bind -o ../app/libs/core.aar -target "${list:1}" -androidapi 24 -javapkg=app.raha -libname=box -trimpath -buildvcs=false \
    -ldflags "-X github.com/sagernet/sing-box/constant.Version=$(go list -m -f '{{.Version}}' github.com/sagernet/sing-box | cut -c2-) -X runtime.godebugDefault=multipathtcp=0,tlssha1=1 $flags" -tags "$tags" .)
fi

if [ -z "${ONLY_XRAY:-}" ]; then
  # The generated code loads the library of the APK; it has to take a downloaded one instead when Cores.java names it.
  t=$(mktemp -d)
  (cd "$t" && jar xf "$OLDPWD/app/libs/core-sources.jar" go/Seq.java && jar xf "$OLDPWD/app/libs/core.aar" classes.jar
    grep -q 'System.loadLibrary("box");' go/Seq.java
    sed -i 's/System.loadLibrary("box");/String own = System.getProperty("raha.box"); if (own == null) System.loadLibrary("box"); else System.load(own);/' go/Seq.java
    platform=$(ls -d "${ANDROID_HOME:?where the Android SDK is}"/platforms/android-* | tail -1)
    javac -nowarn --release 8 -cp "classes.jar$([ "${OS:-}" = Windows_NT ] && echo ';' || echo ':')$platform/android.jar" -d out go/Seq.java
    jar uf classes.jar -C out go && jar uf "$OLDPWD/app/libs/core.aar" classes.jar)
  rm -rf "$t"
fi

host=$(ls "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt" | head -1)
cc="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/$host/bin/clang"
out=$PWD/app/src/main/jniLibs
[ -n "${XRAY_SRC:-}" ] || exit 0
for a in "${targets[@]}"; do
  case $a in
    arm64) abi=arm64-v8a triple=aarch64-linux-android24 ;;
    arm) abi=armeabi-v7a triple=armv7a-linux-androideabi24 ;;
    amd64) abi=x86_64 triple=x86_64-linux-android24 ;;
  esac
  mkdir -p "$out/$abi"
  (cd "$XRAY_SRC" && CGO_ENABLED=1 GOOS=android GOARCH=$a GOARM=7 CC="$cc --target=$triple" \
    go build -trimpath -buildvcs=false -ldflags "$flags -extldflags=-Wl,-z,max-page-size=16384" -o "$out/$abi/libxray.so" ./main)
done

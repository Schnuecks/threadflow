#!/bin/sh
# Builds the sniffer firmware for ThreadFlow: Zephyr's IEEE 802.15.4 sniffer sample, with the
# console on the chip's built-in USB port, for the Espressif chips that have an 802.15.4 radio.
# Each image is merged so that it is flashed at offset 0x0, whatever the chip.
#
# Needs: git, cmake, python3 (with venv), xz, curl. Everything else is fetched into the work
# directory (about 3.5 GB).
#
# Usage: build.sh <work directory> <output directory>
set -eu

ZEPHYR_REPO=https://github.com/zephyrproject-rtos/zephyr
# Zephyr main with the sniffer sample; update together with the SDK below
ZEPHYR_REV=9c14df822162046618a90ca6b3a65b45350bdf3f
SDK_VERSION=1.0.1
SDK_MINIMAL_SHA256=ca9bc0ff66fafca1dac9d592a36d953cf16d096a9d09b1c0357f021cf9f6a7eb
SDK_RISCV_SHA256=01750834c471fbdb335c1b8b8aee17010a1968938957db85640c366235771a38
# board, chip, image name
BOARDS="esp32c5_devkitc/esp32c5/hpcore esp32c5 0x2000
esp32c6_devkitc/esp32c6/hpcore esp32c6 0x0
esp32h2_devkitm esp32h2 0x0"

WORK=$(mkdir -p "$1" && cd "$1" && pwd)
OUT=$(mkdir -p "$2" && cd "$2" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)

cd "$WORK"
if [ ! -d .venv ]; then python3 -m venv .venv; fi
. .venv/bin/activate
pip install -q west ninja 'esptool>=5.0.2'

if [ ! -d .west ]; then
  git init -q zephyr
  git -C zephyr fetch -q --depth 1 "$ZEPHYR_REPO" "$ZEPHYR_REV"
  git -C zephyr checkout -q FETCH_HEAD
  west init -l zephyr
fi
git -C zephyr fetch -q --depth 1 "$ZEPHYR_REPO" "$ZEPHYR_REV"
git -C zephyr checkout -q FETCH_HEAD
# only the modules the Espressif radios need
west config manifest.project-filter -- '-.*,+hal_espressif,+mbedtls'
west update --narrow -o=--depth=1
pip install -q -r zephyr/scripts/requirements-base.txt
# radio libraries of the three chips only
west blobs fetch hal_espressif --allow-regex 'lib/esp32(c5|c6|h2)/'

SDK="$WORK/zephyr-sdk-$SDK_VERSION"
if [ ! -x "$SDK/gnu/riscv64-zephyr-elf/bin/riscv64-zephyr-elf-gcc" ]; then
  base=https://github.com/zephyrproject-rtos/sdk-ng/releases/download/v$SDK_VERSION
  curl -sSfL -o sdk.tar.xz "$base/zephyr-sdk-${SDK_VERSION}_linux-x86_64_minimal.tar.xz"
  curl -sSfL -o riscv.tar.xz "$base/toolchain_gnu_linux-x86_64_riscv64-zephyr-elf.tar.xz"
  printf '%s  sdk.tar.xz\n%s  riscv.tar.xz\n' "$SDK_MINIMAL_SHA256" "$SDK_RISCV_SHA256" | sha256sum -c -
  tar xf sdk.tar.xz
  mkdir -p "$SDK/gnu"
  tar xf riscv.tar.xz -C "$SDK/gnu"
  rm sdk.tar.xz riscv.tar.xz
fi
export ZEPHYR_SDK_INSTALL_DIR="$SDK"

echo "$BOARDS" | while read -r board chip offset; do
  west build -p -b "$board" zephyr/samples/net/ieee802154/sniffer -d "build-$chip" -- \
    -DEXTRA_DTC_OVERLAY_FILE="$HERE/usb-console.overlay"
  esptool --chip "$chip" merge-bin -o "$OUT/threadflow-sniffer-$chip.bin" "$offset" "build-$chip/zephyr/zephyr.bin"
done

# Zephyr and Espressif's radio libraries are under the Apache License 2.0
cp zephyr/LICENSE "$OUT/LICENSE-firmware.txt"
cat > "$OUT/NOTICE-firmware.txt" <<NOTICE
The sniffer firmware images are built from the Zephyr Project's IEEE 802.15.4 sniffer sample
($ZEPHYR_REPO, commit $ZEPHYR_REV, samples/net/ieee802154/sniffer) with Espressif's
hal_espressif module and its radio libraries. Both are licensed under the Apache License 2.0
(LICENSE-firmware.txt). The only change is a devicetree overlay that puts the console on the
chip's built-in USB port: firmware/sniffer/usb-console.overlay in the ThreadFlow repository.
NOTICE
(cd "$OUT" && sha256sum threadflow-sniffer-*.bin > SHA256SUMS-firmware.txt)
ls -l "$OUT"

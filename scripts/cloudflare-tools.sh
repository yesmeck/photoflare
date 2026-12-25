# Sourced by build-web.sh on Cloudflare's build machines (Workers Builds), which have Node and GCC, but not the rest of what
# the app needs. No root there, so everything goes in the home folder. Each download has to match its checksum.
tools=$HOME/photoflare-tools
downloads=$(mktemp -d)

# fetch SHA256 URL: prints where the file is. Joined with &&, because `set -e` doesn't reach into $( ).
fetch() {
  local file=$downloads/${2##*/}
  echo "Downloading $2" >&2
  curl --proto '=https' --tlsv1.2 -fsSL --retry 5 --retry-all-errors --connect-timeout 20 --speed-time 30 --speed-limit 10000 -o "$file" "$2" &&
    echo "$1  $file" | sha256sum --check --quiet >&2 &&
    echo "$file"
}

mkdir -p "$tools/wasi-sdk"

# Rust itself: app/rust-toolchain.toml says which version, and rustup gets it at the first use.
rustup=$(fetch dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13 \
  https://static.rust-lang.org/rustup/archive/1.29.4/x86_64-unknown-linux-gnu/rustup-init)
chmod +x "$rustup"
"$rustup" -y --quiet --profile minimal --default-toolchain none --no-modify-path

nsh=$(fetch d6fd87bed647299bafbe81da9b1f5d65a035e4c8af420a237c285cbd632cd200 \
  https://github.com/longbridge/nsh/releases/download/v0.9.0/nsh-linux-x86_64.tar.gz)
tar -xzf "$nsh" -C "$tools"

# Clang, for the C code that becomes WebAssembly. Without its C library: there is none in a browser, and it would get in the way.
clang=$(fetch 92848e3c1e3ba924d88489232ab916af7e7ff143ae9dd5f0e437ee0ba4e88d72 \
  https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-35/wasi-sdk-35.0-x86_64-linux.tar.gz)
tar -xzf "$clang" -C "$tools/wasi-sdk" --strip-components=1 --exclude='*/share/wasi-sysroot'

# NSH also compiles the app's Rust code for this machine, to read which components it has. On Linux that needs Wayland.
for deb in 7e03d8f017d364c7e08d3e294f53ec993e9ffd71e4975cbad11ad07f55047ebe:libwayland-dev \
  6af0aed41d75149bea22fa468f01eb058ffe3e35ef07ff2f13fb88a90387881d:libwayland-client0; do
  file=$(fetch "${deb%%:*}" "https://launchpad.net/ubuntu/+archive/primary/+files/${deb#*:}_1.22.0-2.1build1_amd64.deb")
  dpkg-deb --extract "$file" "$tools/wayland"
done
wayland=$tools/wayland/usr/lib/x86_64-linux-gnu
sed -i "s|^prefix=.*|prefix=$tools/wayland/usr|" "$wayland"/pkgconfig/*.pc

rm -rf "$downloads"
export PKG_CONFIG_PATH=$wayland/pkgconfig LD_LIBRARY_PATH=$wayland
export PATH="$HOME/.cargo/bin:$tools/nsh/bin:$PATH"
export CC_wasm32_unknown_unknown=$tools/wasi-sdk/bin/clang
export AR_wasm32_unknown_unknown=$tools/wasi-sdk/bin/llvm-ar
# Builds are stopped after 20 minutes. This takes little more than half the time of NSH's own settings; the app is 3% larger to download.
export CARGO_PROFILE_WEB_LTO=thin CARGO_PROFILE_WEB_CODEGEN_UNITS=16

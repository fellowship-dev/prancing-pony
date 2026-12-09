# Installing `pony` as one executable

Each release of the inn carries the Rust client built for three machines.
Nothing else is needed: no Node, no Rust, no library.

| Your machine | `target` |
|---|---|
| Linux, Intel or AMD, any distribution | `x86_64-unknown-linux-musl` |
| Mac, Apple silicon | `aarch64-apple-darwin` |
| Mac, Intel | `x86_64-apple-darwin` |

```bash
target=aarch64-apple-darwin
version="$(curl -fsSL https://api.github.com/repos/fellowship-dev/prancing-pony/releases/latest | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p')"
from="https://github.com/fellowship-dev/prancing-pony/releases/download/v$version"
curl -fsSLO "$from/pony-$version-$target.tar.gz"
curl -fsSLO "$from/SHA256SUMS"
grep "pony-$version-$target.tar.gz" SHA256SUMS | shasum -a 256 -c -
mkdir -p ~/.local/bin
tar -xzf "pony-$version-$target.tar.gz" -C ~/.local/bin
pony doctor
```

The `shasum` line must answer `OK` before you unpack; on a Linux without
`shasum`, `sha256sum -c -` does the same. If `pony` is not found afterwards,
`~/.local/bin` is not on your `PATH`: add `export PATH="$HOME/.local/bin:$PATH"`
to your shell's profile. Running the same lines again updates the client.

## macOS and a downloaded executable

macOS marks a file that a browser downloaded as quarantined, and refuses to
run an executable so marked that Apple has not notarized: it says `pony`
"cannot be opened because the developer cannot be verified". `curl`, as
above, sets no such mark. If you downloaded the archive with a browser, clear
the mark from this one file after checking it against `SHA256SUMS`:

```bash
xattr -d com.apple.quarantine ~/.local/bin/pony
```

## What was tried

The Linux executable is run by the client tests in the workflow that builds
it. The two Mac executables are built on Linux, where they cannot run; the
workflow checks only that each is a Mach-O executable for its processor.

- **Mac, Intel: tried** on December 9, 2026, from the trial build of this
  workflow. The archive matched `SHA256SUMS`; `hello`, `doctor`, `inbox`,
  `read`, `work` and `say` answered against the pilot for two seats, on the
  `pony.db` the Node client had written.
- **Mac, Apple silicon: not tried** yet.
- `pony on`, the hooks and `pony watch` on a Mac: **not tried** yet.

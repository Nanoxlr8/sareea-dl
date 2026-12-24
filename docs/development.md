# Build, run and test

The README has the short version. This page is the full command list. Documentation index: [README](../README.md).

## Requirements

Windows 10/11 x64, Node 24 or newer and npm (developed on Node v24.14.1, npm 11). The engine, CLI and
tests run straight from the TypeScript sources with Node's type stripping. The app is bundled with
esbuild, so Electron does not need to strip types. Building (not running) the native-messaging host needs
`csc.exe`, the C# compiler that is part of the .NET Framework 4 on every Windows 10/11 PC.

## Run

```
npm install                    # once: electron, esbuild, @electron/packager
npm test                       # 431 tests (engine, app logic, interface, IPC audit, build flavours, bridge, extension logic, native host), about a minute
npm start                      # build the TEST flavour (dist-test/), then open the desktop app
npm start -- --self-test       # same, then prove an end-to-end download through the app and quit
npm run build                  # esbuild, RELEASE flavour -> dist/ (main.cjs, preload.cjs, renderer/, extension/, host/)
npm run build:test             # esbuild, TEST flavour    -> dist-test/
npm run package                # RELEASE: build + package -> out/Sareea DL-win32-x64/ (app + sareea-dl-host.exe),
                               #   out/extension and out/sareea-dl-extension.zip; fails if any test hook is found in it
npm run package:test           # TEST flavour -> out-test/ (self-test and end-to-end hooks; never ship it)
npm run check:release          # search the release package for test hooks (also part of `npm run package` and `npm test`)
npm run e2e:extension          # real Chrome (E2E_BROWSER=edge for Edge) + packaged TEST app (out-test/), throw-away profile
npm run dl -- <url> [options]  # the phase-1 command line tool
npm run icon                   # redraw assets/icon.png and icon.ico (already committed)
```

Note: npm 11 may skip Electron's download script during `npm install` (it warns about install scripts).
If `node_modules/electron/dist` is missing, run `node node_modules/electron/install.js` once. Run the npm
scripts from a normal path: they call `node scripts/*.mjs` directly because a `&` in the folder name
breaks `.bin` shims under cmd.exe.

Packaged app: `out/Sareea DL-win32-x64/Sareea DL.exe` (asar on, app icon, hardened fuses, see [security.md](security.md)), with
`sareea-dl-host.exe` next to it and the extension in `resources/extension`. That is the **release** flavour: it
contains no test hook. `out-test/` is the **test** flavour used by the self-test and the end-to-end test (see
"Build flavours" in [security.md](security.md)). `out/`, `out-test/`, `dist/` and `dist-test/` are not committed.

### Browser extension

Settings has **Install browser integration** and **Remove browser integration** (off by default, nothing registers
itself). Install, then load `out/extension` (or the folder the Settings button opens) in Chrome or Edge with
Developer mode, Load unpacked. Capture rules, the permission table and why each permission is needed, how cookies
are handled, how the host works, test results and limits: [docs/extension.md](extension.md).

### `--self-test`

Test flavour only (`npm start -- --self-test`, or `out-test/Sareea DL-win32-x64/Sareea DL.exe --self-test` after
`npm run package:test`). The release exe does not know the switch. It runs in a throw-away profile in the temp
folder and uses the real window. It checks that the page is served from `app://sareea/index.html` (not `file:`),
that the scheme handler serves only the renderer files and refuses traversal, that the page has no Node access
and no CSP errors, that hostile IPC calls are refused, that the bridge pipe answers and rejects bad input, then a
bridge "add" opens the prefilled Add dialog and the file (12 MiB from a server inside the app, no internet needed) is
downloaded with a pause on the way, removed and brought back, and Settings, Arabic, the dark theme and the mini window
work. It prints `SELF-TEST PASS` or `FAIL` plus a JSON report (25 checks) and exits 0 or 1.
Options: `--self-test-out=<file>` (also write the JSON there), `--screenshot-dir=<dir>` (save PNGs and show the window).
It leaves its temp profile (`%TEMP%\sareea-selftest-<pid>`) for you to delete.

`npm test` also starts the real app (`test/app-restart.test.ts`) and kills it, crashes its page and asks it to quit, where
Electron and a screen are available. On Linux the tests that need `csc.exe` or a Windows pipe are skipped.

### Regenerating the README screenshots

```
npm run screenshots
```

This builds the page in the test flavour, opens it on its built-in sample data (`index.html?mock`) in a headless Chrome or
Edge, and saves the scenes of `src/main/showcase.ts` into [images](images). It needs no network and nothing of this PC can show
up. It takes about a minute and a half, because the speed graph covers a minute. `--self-test-showcase=<dir>` in the packaged
test flavour (`npm run package:test`) takes the same scenes in the real window, with the fonts of Windows.

The extension popup picture comes from the end-to-end run: set `E2E_SHOTS=<folder>` before `npm run e2e:extension` and it
writes `popup.png` (temporary browser profile, nothing of the real browser is touched).

### Working on the interface

`src/renderer` runs in any Chromium browser without the app: build the test flavour, serve `dist-test/renderer` and open
`index.html?mock`. The options (language, theme, 5000 rows, empty list and so on) are listed at the top of `src/renderer/mock.ts`.

### Continuous integration

`.github/workflows/ci.yml` runs all tests on Linux and on Windows, makes the release package, the installer and the portable zip
(kept as artifacts), runs the self-test and the extension test, and then `test/installed.ps1`: it installs the release on a real
desktop, downloads through a kill, waits for Windows to bring the app back, lets it hang, quits it from the tray, updates and
uninstalls it, and prints screenshots and the CPU and memory of the idle app into the log. Run it on a test machine only.

## Release artifacts (portable zip and installer)

```
node scripts/package.mjs --out=release/build          # release flavour into release/build (leaves out/ alone), gate included
node node_modules/electron-builder/cli.js --win nsis --x64 --prepackaged "release/build/Sareea DL-win32-x64" --config electron-builder.json
node scripts/release-artifacts.mjs                    # portable zip + copy of the setup exe + SHA256SUMS.txt in release/
```

The installer is a per-user NSIS setup (`build/installer.nsh`) built from the already fused app folder; electron-builder does not
touch the exe or the asar. The uninstaller removes the HKCU `NativeMessagingHosts\com.sareea.dl` keys for Chrome and Edge, and never
deletes downloads. Portable mode: a `portable.txt` next to the exe keeps userData in a `data` folder beside it (`src/app/portable.ts`).
`release/` is not committed.

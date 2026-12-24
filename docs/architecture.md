# Architecture, design decisions and limits

## Architecture

```
src/
  index.ts      engine public API
  download.ts   Download class: the engine (probe, segments, workers, retry, sidecar, verify, rename)
  probe.ts      the first GET, which is also the first connection: size, ranges, ETag, name, MIME; is it the expected file?
  hosts.ts      how many connections each server puts up with, learned and remembered
  hash.ts       SHA-256 in a worker, with progress
  files.ts      small JSON files that survive a crash (temporary file, flush, backup, rename)
  errors.ts     the error and warning codes
  segments.ts   pure logic: pieces handed out from the front of the file, sharing the rest of a slow connection, validation
  throttle.ts   shared token-bucket Limiter, changeable at runtime
  queue.ts      Queue: concurrency cap, global limiter, priority and order, undo, history, JSON persistence
  filename.ts   Windows-safe names, Content-Disposition (incl. filename*=UTF-8''), uniqueName
  http.ts       thin node:http(s) client: redirects, no auto-decompression, error classes
  format.ts     size parsing and formatting for the CLI
  cli.ts        command line front end
  app/          pure app logic shared by main, preload and renderer (no Electron), all unit tested
    api.ts        view types and the window.sareea API type (channel names are literals in preload.ts / ipc-handlers.ts / windows.ts, not here)
    app-scheme.ts the app://sareea scheme: constants and resolveAppRequest (URL -> file inside the renderer folder, or refusal)
    ipc.ts        validators for every renderer request, sender check (isTrustedSender)
    paths.ts      folder rules
    links.ts      links in any text, number ranges
    test-hooks.ts test-flavour only: SAREEA_DL_TEST_DIR, --self-test switches, pipe suffixes (absent from the release bundle)
    settings.ts   settings model, defaults, strict patch and lenient load validation
    categories.ts extension -> category, sidebar filters, risky file types, link detection
    protocol.ts   bridge protocol parsing, limits, reply format, line splitter
    strings.ts    every UI string in English and Arabic
    fmt.ts        size, speed, time and date formatting (Arabic units, Western digits)
    redact.ts     secret stripping for logs
    browser-integration.ts  host name, extension ID, host manifest, registry keys (shared with the host build)
    nativemsg.ts  native messaging framing (4-byte length + JSON) as the browser sees it
  main/         Electron main process
    browser-integration.ts  install/remove the host registration (manifest file + HKCU values via reg.exe)
    main.ts       start and end of the app, wiring, session hardening
    windows.ts    main and mini window: lazy page, crash reload, saved place, events to the pages
    ipc-handlers.ts  one checked handler per request of the pages
    presence.ts   tray icon and menu, taskbar progress and buttons, keeps the PC awake
    notices.ts, grouper.ts   Windows notifications, grouped
    keep-alive.ts, run-log.ts   the scheduled task, and runs.log with every start and end
    schedule.ts, finish.ts   hours of the queue, "when finished" with its countdown
    held.ts       answers already opened by a check, kept for the download that follows
    proxy.ts, clipboard-watch.ts, window-state.ts   what their names say
    controller.ts the app's brain: queue, settings, bridge tokens, actions (no Electron imports, tested)
    bridge.ts     named-pipe server and pipe ACL clean-up (buildPipeAclCommand: absolute powershell.exe, fixed arguments)
    preload.ts    contextBridge API, literal IPC channels
    logger.ts     redacting daily log files
    selftest.ts   the --self-test run (test flavour only)
    showcase.ts   the scenes of the README pictures, and the --self-test-showcase run that takes them in the real window (test flavour only)
  renderer/     the sandboxed pages: index.html with main.ts, mini.html with mini.ts (the mini window)
    store.ts, search.ts, state.ts   the list model (views, sort, groups, selection), the search words, the paint loop
    vlist.ts, rows.ts, list.ts      the list: only the rows in sight exist and they move with transforms
    sidebar.ts, details.ts, add.ts, settings.ts, palette.ts, dialogs.ts, menu.ts, toasts.ts   one file per surface
    actions.ts, api.ts, i18n.ts, dom.ts, icons.ts, graph.ts, widgets.ts   what they share
    tokens.css    colours, sizes and motion, light and dark; controls.css, app.css, surfaces.css and mini.css use only these
    mock.ts       sample data for index.html?mock (test flavour only, not in the release bundle)
  extension/    browser extension logic (bundled by esbuild, unit tested): capture.ts (decision rules, settings),
                cookies.ts (per-site gating), strings.ts (popup words, English and Arabic), flow.ts (hand-over and right-click behaviour, browser APIs injected),
                native.ts (messages to the host), background.ts (service worker), popup.ts
extension/      manifest.json (public key, permissions, CSP), popup.html/css, icons
host/           SareeaHost.cs: the native-messaging host (C# 5, compiled by csc.exe from the .NET Framework)
scripts/        build.mjs (esbuild, release and test flavours), build-host.mjs (csc, with or without TEST_HOOKS), start.mjs,
                package.mjs (packager + fuses + extension zip + release gate), check-release.mjs (hook-string gate),
                fuses.mjs, zip.mjs, make-icon.mjs, make-extension-key.mjs, e2e-extension.mjs (real-browser test, test flavour)
assets/         icon.png, icon.ico (drawn by scripts/make-icon.mjs)
docs/           protocol.md (the pipe), extension.md (extension, host, permissions, tests)
test/           node:test suites + a local range-capable test server (helpers.ts) + fixtures/FakeApp.cs
```

How a download runs:

1. **One GET is the probe.** `Range: bytes=0-` is asked for and its answer read as the first connection. It gives the size, the
   name and the kind; there is no HEAD, so a one-time link is not used up. A web page where a file was expected is refused.
2. **Resume check.** With `<name>.sareea.json` present, the first request starts where the data ends. Size, ETag and
   Last-Modified are compared, and for a server with changing ETags also a piece of the data. A file that changed is an error
   with a choice for the user; partial data is never thrown away by itself.
3. **Pieces.** Connections take pieces from the front of the file, sized by their speed, and write them at their place in a
   preallocated `<name>.part`. Ranges count as working once a second request has proven it. At the end, a free
   connection takes over part of what a slower one still has.
4. **Limits of the server.** Extra connections that are refused go away while the others carry on; the limit is remembered per
   server for a week and tried again now and then.
5. **Waiting is not an error.** While the network, the name lookup or the server is away the download waits and retries (up to
   every 60 s, and at once when the network is back or the PC wakes). Only answers such as 404, an expired link
   or a full disk end it, with a code from `errors.ts`.
6. **Progress record.** Every 5 s, and on pause, the data is forced to the disk and then the record is written, so it is never
   ahead of the data. A record that cannot be read never blocks: the data is compared, or fetched again.
7. **Finish.** Check the size, compare the SHA-256 if one was given, rename to a unique final name.

A server without ranges gets one connection; a pause then starts from the first byte again, and the app says so.

Files next to a download: `<name>.part` (data) and `<name>.sareea.json` (URL, size, ETag, segment
progress).

Engine security notes: only `http:` and `https:` (also for every redirect); Cookie, Authorization and
Proxy-Authorization are dropped when a redirect leaves the original origin; error messages show origin and
path only; the sidecar and queue file do contain the URL itself (needed to resume), so treat links with
tokens in the query string as sensitive; server-supplied file names are sanitised (path parts, `..`,
control and bidi characters, `<>:"/\|?*`, trailing dots, reserved device names, over-long names).

## Design decisions and limits

* **Queued vs paused.** "Add to queue" holds an item until Start queue, or until the schedule opens. A download started by hand
  runs whatever the schedule says.
* **Removing** takes the row away at once; partial data and files go after 8 seconds, so Undo is possible until then. Files go
  to the Recycle Bin. **Download again** keeps the row and starts from zero.
* **Staying alive.** With "Start with Windows" on, a scheduled task of the user looks every 5 minutes whether the app runs. It is
  the app's own exe with `--keep-alive`, which leaves at once when a copy runs or the user has quit. A copy that hangs does
  not answer it (`life-sign.ts`) and is ended and replaced after 40 seconds. `logs\runs.log` says when
  the app started and ended, and why, without links or file names.
* **Folders.** With category subfolders on, the default folder gets `Compressed`, `Documents`, `Music`,
  `Programs`, `Video` or `General` (unknown types). A folder chosen with Browse is used as it is.
* **Cookies after a restart.** Headers are not stored, so a bridge download that was paused and survives an
  app restart resumes without its cookie (the server may refuse; send the link again from the browser).
* **Browser hand-over.** The native host is a small .NET Framework program (`host/SareeaHost.cs`), not a mode of
  the Electron exe: Electron writes a stray CR LF to stdout at start-up, which breaks the browser's length-prefixed
  framing (measured, details in [docs/extension.md](extension.md)). The host is built with the `csc.exe` that
  ships with Windows, so users need neither Node nor an SDK. A browser download is held until the app accepts it
  and is cancelled only then, so an unreachable app never loses a download. Extension settings (file types,
  minimum size, pause) live in the extension; the app has no say in what the browser hands over. The extension is
  loaded unpacked; there is no store listing. The end-to-end test keeps the app's data and pipe apart from a real
  install with `SAREEA_DL_TEST_DIR`, which exists only in the test flavour (see [security.md](security.md), Build flavours).
* **Not done:** code signing, SOCKS proxies, site grabber, video capture,
  auto-extraction, FTP, HTTP/2 specifics, a UI for changing the detail panel size, Firefox, and a
  store listing for the extension.

# The desktop app

* **Main window.** A sidebar with the views (All, Downloading, Queue, Completed, Failed) and the file types, a live speed card
  with the speed limit, and the list, grouped by what is running, what is next and the day it finished. Several files can be
  selected (click, Ctrl, Shift, `Ctrl+A`); a bar then offers what can be done with them. A link dropped on the window is added.
* **A row** says in words what is going on. A failed file gives its reason and one button that fixes it: Renew link, Retry or
  Download again. Finished files offer Open and Show in folder.
* **Search** understands words and filters: `type:video`, `size>1gb`, `site:example.com`, `is:failed`, `-word`, `"exact words"`.
* **Add links.** One link, many, or any text with links in it, and ranges such as `part[01-20].zip`. Every link is asked for its
  name and size and can be left out. Folder, connections, speed limit, start time and an expected SHA-256 are optional.
  "Add to queue" leaves the files in the queue without starting them.
* **Details.** Which parts of the file have arrived, the speed over time, where it is saved, its own speed limit and
  connections, the SHA-256.
* **Settings.** Saving, Speed, Schedule (run the queue, or go slower, at certain hours), Appearance (theme, language, compact
  rows), App, Browser, Network (proxy), About. Changes apply at once.
* **Removing** a file from the list can be undone for a few seconds. Deleting finished files asks first and uses the Recycle Bin.
* **Keys.** `Ctrl+N` add, `Ctrl+V` add from the clipboard, `Ctrl+F` search, `Ctrl+K` commands, `Ctrl+1` to `Ctrl+5` views, `Ctrl+,` settings,
  arrows move, `Space` pause or resume, `Enter` open or details, `Alt+Enter` details, `Alt+Up` and `Alt+Down` order in the queue,
  `Shift+F10` menu, `Del` remove, `Shift+Del` delete the file.
* **Mini window.** A small always-on-top strip with the progress, the speed and one pause button.
* **When everything is finished** the app can quit, put the PC to sleep or shut it down, after a countdown that can be cancelled.
* **Tray.** Closing the window hides it to the tray (setting); the first time a message says so. The menu has the state, Add links
  from the clipboard, Pause all or Resume all, the speed limit, the mini window, When finished, Settings and Quit. Quit pauses
  everything cleanly and saves first. A second launch just shows the running window.
* **Start with Windows** (on by default, except in the portable copy) starts the app hidden, and a scheduled task (`Sareea DL keep alive`) starts it again within five minutes
  when it stopped by itself. After Quit it stays away until the next sign-in or start.
* **Taskbar.** Progress, yellow while waiting for the network, red after a failure until the window is looked at, and a Pause all /
  Resume all button on the thumbnail. The PC does not go to sleep while something downloads (setting).
* **Notifications.** When downloads complete or fail (settings), several within three seconds in one message, with a button to show
  the file, retry or renew; and, with clipboard watch on, when a link to a downloadable file type is copied.
* **Network.** Uses the proxy of Windows, none, or your own (HTTP, with user name and password; the password is encrypted by
  Windows). Certificates that Windows trusts are trusted.
* **Persistence.** `%APPDATA%\Sareea DL\` holds `queue.json` (unfinished), `history.json` (finished), `settings.json`,
  `window.json`, each with a `.bak` copy, and `logs\`. Unfinished downloads come back **paused**, or go on with the setting
  "Continue unfinished downloads" and always after a crash.
* **Mark of the Web.** Finished files get a `Zone.Identifier` stream (zone 3, link origin and path),
  so SmartScreen and Office treat them as downloaded from the internet.

## Local bridge for the browser extension

The app listens on `\\.\pipe\sareea-dl-<username>`: newline-delimited JSON, request
`{v:1, id, type:"add"|"ping", url, fileName?, referrer?, headers?{cookie?, userAgent?}, pageUrl?, finalUrl?, mime?, totalBytes?}`,
reply `{v:1, id, ok, error?}`. An "add" opens the Add dialog prefilled for the user to confirm, unless
"Start browser downloads without asking" is on. Cookies stay in memory for that one download.
The browser reaches it through the native-messaging host `sareea-dl-host.exe`
([docs/extension.md](extension.md)). Full description, limits and examples: [docs/protocol.md](protocol.md).

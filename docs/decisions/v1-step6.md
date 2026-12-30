# v1 step 6: packaging and updates

Up: [v1-app.md](v1-app.md) › *Built in order*, step 6, and decisions 2 (signing) and 3 (updates that roll back).
Songbrew's release path is the pattern: the same
electron-builder 26.18.0 and electron-updater 6.8.11, every system's packages built on this Mac, the Store's MSIX on
GitHub's Windows machine. Status: **passed (2026-11-18)**: built, its fresh review's 37 findings fixed, every proof passed again, then its
final pass.

## Decided (2026-11-18)

1. **Two kinds of update.** An ordinary one never restarts hubnx Agent: the line stays, and the menu-bar icon gets a dot
   after 7 days. **A security update** (marked so in the release's feed) restarts it once by itself, in the person's
   quiet hours, only when nothing runs and no card waits; said before, in the line ("This update fixes a security
   problem. hubnx Agent restarts tonight between 1:00 and 5:00 AM when it isn't working, or restart now"), and after,
   in the thread ("hubnx Agent restarted at 3:02 AM to fix a security problem; nothing was running"). Schedules catch
   up as after sleep. Why: an always-on agent that reads mail and pages must not sit on a known hole for weeks; the
   one unasked restart is kept to fixes that need it, and told before and after.
2. **The size, like for like**: [Nod's docs](https://nod.n8n.io/docs/get-started/install-desktop/) (read
   2026-11-14) say "the app and its runtime are about 1.8 GB to download", with no model. Ours: "About 125 MB to
   download (Nod: 1.8 GB). A local AI adds its model, as with any app." Measured again after signing, before any page
   says it.
3. **Removing it in step 6**, the list as written; the files folder's tick stays on but shows its size and "may hold
   your own files".
4. **First open and the Windows page's draft words**, as written.
5. **Partner Center's reservation**: the MSIX's four identity lines come from reserving the name there, done
   2026-11-20 (`app/scripts/package.ts` › `storeIdentities`). A test install's MSIX carries a placeholder identity
   instead, and the Store's upload stays out of the proof.
6. `%APPDATA%` on Windows, and Linux's autostart file written by hubnx Agent, agreed.
7. **After the fresh review (final pass, 2026-11-18)**:
   - Agreed: the security fix's dot after 2 days and its restart only after 10 untouched minutes; a login start
     opening behind; Delete all never touching home, its parent or the root.
   - The download page (step 8): the .deb first, then the AppImage "for other Linux systems", saying it can't run
     commands on Ubuntu 24.04 and later.
   - Windows' interim refusal stands until step 7. On a Windows too old for MXC at launch it becomes "Commands need
     Windows 11 version 24H2 or later, whose own sandbox keeps them safe; everything else works."
   - The update-signing key needs a backup: lost, installed copies could never take another update.

## Built so far (2026-11-18)

- **6a**: Windows keeps data in `%APPDATA%\hubnx Agent`; Linux's Open at login writes its own autostart file; the
  AppImage's sandbox refusal says what to install.
- **6b, updates** (`app/electron/updates.ts`, `update-rules.ts`, `update-record.ts`; the window's
  `update-view.ts`): the line, What's new, Restart when done, the security fix's quiet-hours restart said before and
  after, the menu bar's item and its dot after 7 days, Settings › About. The one notes file marks a security fix
  ("## 0.2.0 (security)" in the feed). `app/scripts/check-updates.ts`: 11 passes.
- **6c, Go back** (`previous-version.ts`, `data-snapshot.ts`; the core's `dataVersion`): this version kept before an
  update is ready (a ditto zip, Windows' tar, an AppImage copy); the data snapshotted when a version changes how it's
  kept; the swap made by a helper once hubnx Agent has quit; "Before going back <date>" never deleted.
- **6d, Delete all** (`remove-everything.ts`, the window's `removal-view.ts`; the core's record of the models it
  downloaded): `app/scripts/check-remove.ts`, 7 passes.
- **6e, signed packages** (`app/scripts/package.ts`): Developer ID and notarization, the feed on GitHub's Releases,
  the notes in the feed, the MSIX with its placeholder identity, the packaged app named `hubnx-agent`.
- **The proofs** (`app/scripts/check-update.ts` on this Mac; `check-update-runner.ts` with the `linux-packages` and
  `windows-packages` workflows; the .deb's command first through a probe, now through the installed app's own
  `--sandbox-self-test`). Their first runs found and fixed:
  - Linux: every sandboxed command in a packaged copy failed "not found". A shell can't see into the app's archive;
    the core now names the unpacked helpers.
  - Mac: Squirrel's reopening came to the front. hubnx Agent now reopens itself, in the background when it wasn't in
    front, and a version opened from behind starts without its window: a security restart at night never takes the
    screen.
  - What's new on first open now uses the notes the feed brought. The updater's cache and Windows' install folder
    were `@surehandapp`; the packaged app is named `hubnx-agent`.
  - The update itself passed on the Mac: 0.0.2 → 0.0.3 in 33 s, still this user's, signed, accepted by macOS.
- Their second runs found and fixed: on Linux, hubnx Agent didn't start where the locale reads "en-US@posix" (Intl
  refused it); on the Mac, a copy opened behind came to the front when its first window showed (`--background` now
  opens it without taking the screen). They passed: **Windows whole** (the installer installs, updates 0.0.2 → 0.0.3 in
  18 s, What's new, Go back, 0.0.3 skipped; the MSIX test-signed, installed, started from Start); **Linux's .deb**
  (installed by apt with bubblewrap, socat, ripgrep and its AppArmor profile, a sandboxed command run as the installed
  app on Ubuntu 24.04 with unprivileged user namespaces restricted); **the Mac's every step** but the screen (update,
  What's new, Go back, never downloaded again).

- **Third runs: every proof passed** (2026-11-18). The Mac (signed, notarized Intel copies): 0.0.2 → 0.0.3 in 33 s,
  What's new on first open with its Go back hint, Go back's question, 0.0.2 in place again, 0.0.3 recorded as skipped
  and not downloaded again, never taking the screen. Linux on GitHub's Ubuntu 24.04: the .deb's sandboxed command,
  the AppImage updated in 11 s and gone back. Windows: as above. All 849 tests and 13 app checks, and the screens at
  four sizes in both themes (`local/screens/23-*`, the clarity check: the footer no longer repeats About's version).
- **Signed sizes** (2026-11-18): the Apple-chip .dmg 123.9 MB, the Intel 131.2 MB: "About 125 MB to download" holds
  for the Apple-chip copy, the one most Macs get.

## Step 6's fresh review (2026-11-18)

Two reviewers given the code, not our conclusions: 37 findings (6 high, 11 medium, 20 low), each checked against the
code, all fixed with a test or a proof, or said here (P12).
- **High, fixed**:
  - Packages ran with Electron's fuses open: any program running as the person could make hubnx Agent run its code. Now
    fuses are set and the Mac's entitlements keep library validation (P1).
  - The AppImage's sandbox helper sat under a /tmp the sandbox hides. Its folder is now allowed, and a self-test says
    when commands can't run (P2).
  - Going back across a migration lost the update record (A1), and a second go back in a day failed halfway (A2).
  - Windows' helper scripts misread non-English and `%` paths (A3).
  - Delete all could have deleted the home folder if it was set as the files folder (A4).
- **Medium, fixed**:
  - Windows and Linux update files are now signed with hubnx Agent's own key and checked before installing (P3; the
    private key is never in the repo).
  - One Mac feed names both chips (P4).
  - Only a check build ("hubnx Agent Check", its own app) answers a DevTools port (P5).
  - The Linux proof now runs hubnx Agent's own sandbox code (P6).
  - Open at login follows a renamed AppImage (A8, P7).
  - A security fix gets the dot after 2 days and restarts only after 10 idle minutes (A9, A14).
  - Swaps are made whole before replacing anything (A7), and the version kept for Go back survives the next download
    (A18).
- **Found by the proofs after the fixes** (the new checks working):
  - The main process's CommonJS bundle couldn't find the sandbox runtime's folder, so its self-test named the helper
    inside the archive. Now found with `require` there.
  - A relaunch stopped before its start left the "open behind" record for the next open, which then had no window. The
    record now lasts 3 minutes.
  - Windows' installer relaunches through the shell, passing on no environment. A check build now keeps its own data
    folder, which the proof uses unset, as a person's install does.
- **Every proof passed on the fixes** (2026-11-18):
  - **Mac** (check builds, signed and notarized): 0.0.2 → 0.0.3 in 36 s, Restart held while a card waited, the newer
    open on this data, What's new, Go back, 0.0.3 skipped and not downloaded again, fuses and entitlements. Its "never
    taking the screen" wasn't measured then: the watcher looked for the release's name while the proof ran the check
    build. Measured on 2026-11-20 with the watcher using packaging's own name for the check build, and its window
    kept hidden (it had been shown behind, which macOS may draw over the person's work). macOS listed that hidden
    window under the watched name. In 2,484 reads of the frontmost app and 357 of the windows on screen, the check
    build was never in front and never on screen, Squirrel's reopening included.
  - **Linux** (GitHub's Ubuntu 24.04, user namespaces restricted):
    - the installed .deb's own self-test: "ran: exit 0; sandboxed-ok";
    - the AppImage updated, opened on its data and gone back, its commands refused with "install hubnx Agent's .deb";
    - a release build: fuses set, opened with its window drawn, no DevTools port answered, never plain Node.
  - **Windows**: the installer installed, updated, opened on its data and went back; the Store's MSIX (test identity)
    started from Start, running from `WindowsApps`.
  - 867 tests, 13 app checks, the screens.

## Measured (2026-11-18)

Unsigned packages of today's app (`app/scripts/package.ts --unsigned`, into `local/release/`). Signing and
notarizing change these by kilobytes.

| Package | Download | Installed |
|---|---|---|
| Mac, Apple chips (.dmg) | 124.5 MB | 277 MB |
| Mac, Intel (.dmg) | 128.6 MB | 279 MB |
| Windows (NSIS .exe, per user) | 126.8 MB | 382 MB |
| Linux (.deb) | 104.7 MB | 301 MB |
| Linux (AppImage) | 120.0 MB | runs from its file |

- Electron is nearly all of it: 256 MB of the Mac app's 277 MB. hubnx Agent's own code is 12 MB (its archive) and the
  sandbox runtime's 3 MB.
- A local AI adds its model, downloaded once through Ollama: 3.3 GB for the 8 GB tier's `qwen3.5:4b`. A cloud AI
  (Sign in with ChatGPT, a key) adds nothing.
- Against Nod's "about 1.8 GB on a Mac": hubnx Agent is about 125 MB to download and 280 MB on disk, or about 3.6 GB
  with a local model. Whether Nod's figure includes a model is *unverified*: the claim to make is Decided 2's.
- The updater downloads each new version whole, about 125 MB. Up to 0.3.0 it downloaded only what changed, a few
  megabytes: when such a download fails halfway, electron-updater (6.8.11) closes its files while what it was still
  writing goes on, into whatever file is opened next, the whole download that follows among them. So a release no longer
  carries the maps of a file's blocks that those copies ask for first, and they download it whole too.

## 1. An update, as the person meets it

- **Downloaded in the background, never installed over work.** When a new version is ready, a quiet line at the top
  of the window (not a dialog), and the same in the menu-bar menu: "hubnx Agent 0.2.0 is ready · What's new · Restart
  to update".
  - While a turn runs or a card waits, the button reads "Restart when done", and pressing it restarts as soon as
    nothing is running and no card waits ("hubnx Agent restarts as soon as it finishes what it's doing").
  - Not pressed: it installs the next time hubnx Agent quits.
- **What's new**: the version's 1–4 plain lines (one notes file, as Songbrew's), before restarting and once on the
  new version's first open, with "Something not right? You can go back to 0.1.4 in Settings › About."
- **Settings › About**: the version, "Check for updates", and **"Go back to 0.1.4"** when an earlier version is kept.
  - What it asks: "Go back to hubnx Agent 0.1.4? hubnx Agent restarts as 0.1.4. hubnx Agent won't install 0.2.0 again; it
    offers the next version when there is one."
  - When the update changed how data is kept (a migration), it adds: "Your conversations, memory and settings go
    back to how they were before the update, on Nov 12. What changed since is kept in hubnx Agent's data folder, under
    Before going back." Nothing is deleted.
  - One earlier version is kept (about 125 MB), with the data snapshot taken before that update's migration.
- **The Microsoft Store's copy**: About says "The Microsoft Store keeps hubnx Agent up to date", with a button to its
  Store page. No Check for updates, no Go back: the Store installs its own updates, and a bad version is replaced by
  the last good build under a higher number (decision 3's rollback), certified in hours to days.
- **Linux's .deb**: apt owns it, so the line says "hubnx Agent 0.2.0 is out · What's new · Download" (the release
  page), never installing itself through an administrator's password. **The AppImage** updates itself as Mac and
  Windows do (`canReplaceItself` in `app/electron/updates.ts`, as Songbrew does), unless its folder can't be written, when it's told as the .deb is.

**An open call, with a recommendation**: someone with schedules may never quit hubnx Agent, so an update (a security
fix among them) could wait for ever. Recommended: it never restarts by itself (v1-app.md › 3), and the line stays, with a dot on the menu-bar icon after 7 days. The alternative, a
restart in the person's quiet hours when nothing runs, would be the only restart they didn't ask for.

## 2. First open, per system

- **Mac (the notarized .dmg)**: drag to Applications; on first open macOS asks once, "“hubnx Agent” is an app
  downloaded from the Internet. Are you sure you want to open it?" (Open). No warning beyond that: it's signed with
  HubNX's Developer ID and notarized, the disk image stapled. Later, as each is used, macOS asks for notifications;
  turning on Open at login shows macOS's own "Background Items Added". The keychain asks nothing: hubnx Agent's key
  ("hubnx Agent Safe Storage") is its own item. The download page offers the Apple-chip or Intel .dmg by the computer.
- **Windows, the Microsoft Store's copy (first on the page)**: installed from the Store, no warning, updated by the
  Store. Commands are refused with the reason until step 7 (the Windows sandbox), in both copies.
- **Windows, the installer (under it)**: installs for this user alone, no administrator's password. Unsigned, so
  SmartScreen shows "Windows protected your PC: Microsoft Defender SmartScreen prevented an unrecognized app from
  starting" with only Don't run, until More info shows Run anyway. On a Windows 11 PC with Smart App Control on, an
  unsigned installer is blocked outright, with no Run anyway. The page's words (a draft): "Windows may say it
  protected your PC: this installer isn't signed yet. Choose More info, then Run anyway. If Windows blocks it
  outright (Smart App Control), get hubnx Agent from the Microsoft Store, which needs neither."
- **Linux, the .deb (first on the page)**: opened in the software center, or `sudo apt install ./hubnx-agent-….deb`,
  it asks for the computer's password once (apt's) and brings bubblewrap, socat and ripgrep, what the sandbox needs,
  with the AppArmor profile Ubuntu 24.04 needs for it. Nothing more is asked.
- **Linux, the AppImage (under it)**: runs from its file with nothing installed. Without bubblewrap, socat and
  ripgrep, hubnx Agent works but refuses commands, saying in Settings what to install (`sudo apt install bubblewrap
  socat ripgrep`) and that the .deb does it for you. On an Ubuntu that restricts user namespaces (24.04 and later)
  the AppImage can't use them at all: its commands are refused with "install hubnx Agent's .deb", and its window runs
  without Chromium's own sandbox (electron-builder's AppRun turns it off when `unshare -Ur` fails), so text in the
  window that hit a Chromium bug would reach the person's files. That's why the .deb is first on the page and the
  AppImage is for other Linuxes (step 6's review, P12).

## 3. Removing it

What uninstalling leaves:

| What | Mac | Windows (installer) | Linux |
|---|---|---|---|
| Conversations, memory, settings, keys (encrypted), the app's own files | `~/Library/Application Support/hubnx Agent` | `%APPDATA%\hubnx Agent` (today `~\.local\share\hubnx-agent`, a fault this step fixes) | `~/.local/share/hubnx-agent` |
| The files folder hubnx Agent works in | `~/hubnx Agent` | `~\hubnx Agent` | `~/hubnx Agent` |
| The key that unlocks the keys | Keychain: "hubnx Agent Safe Storage" | Windows' own (DPAPI, nothing left) | The secret service: "hubnx Agent Safe Storage" |
| Open at login | Gone with the app | A Run entry in the registry (the uninstaller leaves it) | An autostart file in `~/.config/autostart` (hubnx Agent writes it: below) |
| Updates' cache, macOS's own | `~/Library/Caches/` (the updater's and ShipIt's), the app's preferences file | The updater's cache in `%LOCALAPPDATA%` | — |
| A local AI's model | In Ollama (`~/.ollama`), with Ollama itself if installed for hubnx Agent | Same | Same |
| Outside the computer | The Telegram bot (BotFather's `/deletebot`), an email app password (revoked on the provider's page), a ChatGPT sign-in (ends itself) | Same | Same |

- **Recommended: "Delete all of hubnx Agent's data on this computer" in Settings › About, in this step**. It belongs
  here, not in step 8: the first public build must be removable, as there's no private beta.
  - It asks first, listing what goes, each with its size: conversations, memory and settings; the files folder (a
    tick, on, since the person's own files may be there); each model hubnx Agent downloaded (a tick, on, with Ollama
    itself left alone); the keys and the login item. It names what stays outside: the Telegram bot, an email app
    password, with how to remove each.
  - Then it deletes, quits, and says the last step: drag hubnx Agent to the Trash (Mac), its uninstaller runs (Windows),
    or `sudo apt remove hubnx-agent` (Linux).
- **The download page** says where the files live and points to that button (step 8 writes the page; the words are
  drafted here).
- **The Store's copy**: Windows keeps its data in the package, and removing the app removes it; the button still
  clears the files folder, the models and the keys.

## 4. Where the builds come from

- **Mac**: signed with HubNX's Developer ID and notarized, as Songbrew is. The disk image notarized and stapled
  too, so macOS can check it offline. Hardened runtime with electron-builder's entitlements.
- **Windows**: the MSIX built on GitHub's Windows machine (electron-builder makes one only on Windows), unsigned
  as the Store signs it; its identity must match Partner Center's reservation of the name (Decided 5).
  The NSIS installer built here, unsigned (decision 2).
- **Linux**: the .deb and AppImage built here (nothing compiles), AppImage on the static runtime (no libfuse2).
- **The updates' feed**: GitHub Releases of `hubnx/agent` once it's public at launch,
  electron-updater's GitHub provider; until then, checks serve their own feed from this computer. A staged rollout
  (decision 3) by the feed's percentage: electron-builder writes no `stagingPercentage`, so step 8's release step
  adds it to each feed it uploads (latest.yml, latest-mac.yml, latest-linux.yml), with each file's `.sig` beside it
  (step 6's review, P3, P4).
- **Songbrew's traps, applied**: the Store copy skips the updater (`process.windowsStore`); the Mac App Store
  isn't our route (it refuses self-updating apps and downloaded code); packages go to a draft release (GitHub's
  artifact storage refused 187 MB); a script-opened app makes Squirrel ask for an admin password, so checks open the
  packaged app through macOS (`open -g -j`); `ELECTRON_RUN_AS_NODE` from VS Code's terminal is removed; pnpm's
  `allowBuilds` (`electron-winstaller` off: the app builds NSIS, not Squirrel); the AppImage's single-instance lock
  let go before the newer copy opens; the .deb depends on `libasound2t64 | libasound2`.

## The proof (v1-app.md › step 6)

On this Mac (Intel) and GitHub's Windows and Ubuntu runners.
- **Mac** (`app/scripts/check-update.ts`, Songbrew's pattern): an older and a newer signed, notarized Intel copy;
  the older opened through macOS, finding the newer served from this computer; the line, What's new, Restart to
  update refused while a card waits and done when it's answered; the newer in place, accepted by macOS; then Go back,
  the older again, with a migration's snapshot restored.
- **Windows** (GitHub): the installer installs silently for the user, starts, updates to a newer build, goes back;
  the MSIX test-signed, installed and started from Start, its About naming the Store.
- **Linux** (GitHub's Ubuntu 24.04, where unprivileged user namespaces are restricted as on a desktop): the .deb
  installed by apt with its dependencies and profile, the installed app's own `--sandbox-self-test`; the AppImage
  updating itself and going back; a release build's locks (`app/scripts/check-release-locks.ts`).
- Every check hidden, never taking the screen (`app/electron/check-run.ts`); results in `local/update-check/`.

## Costs

Kept private.

## Steps outside the code this needs

Kept private.

## Also fixed in this step

- Windows' data folder: `%APPDATA%\hubnx Agent`, as Windows apps keep theirs (no Windows copy exists yet, so nothing
  moves).
- The AppImage's sandbox refusal said in words with what to install.
- Open at login on Linux: Electron has no login item there, so today's toggle does nothing; hubnx Agent writes and
  removes `~/.config/autostart/hubnx-agent.desktop` itself.

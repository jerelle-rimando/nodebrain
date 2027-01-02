# Changelog

What changed in each NodeBrain release, newest first. Downloads are on the [Releases](https://github.com/jerelle-rimando/nodebrain/releases) page.

Entries before 0.6.0 are taken from the release notes published with each version on GitHub. Their install instructions and "what's coming" sections are left out.

## Unreleased

### Better

- Watch this run: a button on the run and spreadsheet screens that shows the browser so you can follow along.
- Anonymous statistics now cover workflows and spreadsheets only, with stricter privacy. They are still off unless you turn them on, and people who shared before are asked again.

### Fixes

- Fixed: the NodeBrain cursor didn't appear when you opened the browser window yourself during a run.

## 0.7.0 (2026-12-13)

### Security

- Other programs on your computer, and web pages, can no longer control NodeBrain. Before this, anything running on your computer could start runs or add integrations without you. Only the NodeBrain app itself can now.
- A program already running under your Windows account can still read NodeBrain's memory and files directly. No app can prevent that, so keep software you don't trust off that account.

### Attaching files

- Workflows can now attach files. When you attach a file while recording, by clicking a **Choose file** button, a link or an upload area, the recording keeps it as a step that attaches a file. Before, that step was recorded wrongly and the run stopped there.
- The review lists these steps under **Files it attaches**. NodeBrain never keeps the file itself or where it was on your computer, so each run asks for the file again.
- On the run form, each of these steps has **Choose file**. The picker shows the kinds of file the site's upload box asks for, such as PDF, when the site says. You can also choose **Attach it later**: the run stops at that step, you attach the file in the browser window and press **Done**, and the run carries on.
- If a site turns a file down, for example because it isn't a PDF, the run stops at that step and shows the site's message, instead of carrying on.
- If the file you chose has been moved or deleted before the run starts, NodeBrain tells you and doesn't start the run.
- If NodeBrain can't attach the file on a page, the run stops at that step and you can choose **I'll do this step myself**.
- One file per step for now. When a site's upload box takes several files, NodeBrain attaches the one you choose. Files you drag onto a page while recording aren't recorded yet: click the upload area and choose the file instead.

### Dropdowns, typeaheads and dates

- Boxes you type into and then pick a suggestion from, where the choice shows as a tag beside the box, are now recorded as one step. The run form asks for the choice. Before, the typing was lost and every run stopped at the suggestion.
- A choice that isn't in the box's list stops the run with a plain message saying so, instead of asking you to point at it.
- Boxes with no label of their own are now named after the label in their row, or the hint the box shows, such as **State and City · Select State**, instead of "9th box · text". A choice from a list is named after the box that opened it.
- Dropdowns built with some web toolkits got class names that change when you click them. Recordings now find those dropdowns by their own name on the page, so a run no longer clicks State when it meant City. Workflows recorded before this keep their old steps: record them again, or fix the steps by pointing when they stop.
- A date picked on a calendar is now recorded as one date that the run form asks for, when the date box also takes typing. Write the date any common way, such as 2001-03-15 or 15 March 2001, and the run types it the way the site shows dates. When the recorded date doesn't show whether the site writes the day or the month first, such as 03/12/2001, the review asks you. When the box doesn't take typing, the calendar clicks are kept and the review says that every run picks the same date.
- Pointing at a choice in a dropdown that closes when you click elsewhere now works. Open the list in the browser, then press **Point at it** on the bar at the bottom of the page, or press F2.

### Running from a spreadsheet

- A workflow can now run once for every row of a spreadsheet. On the run form, choose **Run from a spreadsheet**, then the sheet (.xlsx or .csv) and, when the workflow attaches files, the folder they're in. Row 1 holds the column names.
- When an Excel workbook has more than one tab, the sheet shows which tab is read, such as **3 rows · Invoices**, and **Tab** switches to another one. Switching reads that tab's rows and matches its columns again.
- The spreadsheet screen only asks for what NodeBrain can't work out itself. NodeBrain matches columns to the boxes by their names. When everything matches, it says so in one line, with **Change** if you want to see or change the columns. When a box has no column, such as a **Picture** box in a sheet whose column is called **Photo**, a notice asks you to choose its column, and nothing runs until you do.
- Every row of the sheet is listed in a table, with its values exactly as they'll be typed, such as dates written the site's way. Tick the rows to run: every row that can run starts ticked. Rows you leave unticked don't run, and the results file lists them as **Not picked**.
- Rows that can't run are caught before anything runs: a date NodeBrain can't read, a file that's missing from the folder or can't be attached, or an empty cell a box needs. Their tick box is off, the cell with the problem is marked, and a line under the table says what's wrong and how to fix it. The folder shows how many of the sheet's files it found.
- Rows run one after another. A choice the site's list doesn't have can only be found when the run gets there: that row is marked failed with the reason, and the batch carries on. A step that stops working waits for you to fix it as usual, and the rows after it use the fix. If it isn't fixed, or two rows in a row stop at the same step, the batch pauses.
- You can pause or stop a batch. Both let the row that's running finish first.
- Each row's result goes to a new file next to your spreadsheet, **<sheet name> – NodeBrain results <date>.csv**. Your spreadsheet itself is never changed, and secret columns are never written. If the results file is open in Excel, the batch keeps going and NodeBrain updates the file once you close it.
- Numbers keep their leading zeros, such as 00123, and dates in .xlsx files are typed the way the site writes dates. Older .xls files aren't read: save them as .xlsx first.
- If NodeBrain closes while a row is running, that row comes back as **Unsure**: NodeBrain doesn't know whether the site got it, so it never runs it again by itself. It shows the last step it finished and a picture of how far it got, and you choose **It went through**, **Run it again** or **Skip it**. Resuming never runs a row that's done or skipped.
- A row whose run stopped at or after the step that may have sent the form, such as **Submit**, comes back as **Unsure** in the same way, because the site may already have it. NodeBrain never runs it again by itself. Typing, ticking and choosing from lists never count as sending; clicking a button such as Submit, Save, Next or Continue, or pressing Enter, does. When NodeBrain can't tell how far the run got, the row is unsure too.
- The picture of an unsure row says which step it shows, and the panel reminds you to check the site itself before choosing **Run it again**: the picture can be from a few steps before the run stopped.
- An earlier spreadsheet whose rows are still waiting for your answer stays in reach when you start another: the spreadsheet screen says so and opens it.
- If you change the spreadsheet before resuming, NodeBrain matches rows by what's in them, not their row number, and asks before running any row it doesn't recognise.
- Picked the wrong spreadsheet or folder? The **X** beside it takes it off so you can choose again. Before a batch starts, **Discard this batch** under the main button deletes it and goes back to the run form. Once any row has run there's no discard, because those rows are the record of what reached the site: use **Stop** instead.

### Run form

- The run form is laid out again in one column. **Run from a spreadsheet** is at the top, beside **Run from a document**, which is coming soon. The boxes are under **Or do it manually**, closed until you open them.
- **Paste a spreadsheet row** is gone: pick the rows you want from the spreadsheet itself instead.
- **Attach it myself when the run gets there** is now **Attach it later**.

### Workflow names

- New recordings are named after the task, such as **Get a quote**. The site shows on the line under the name instead of in it.
- Workflows named by NodeBrain before this show without the site at the front. Names you typed or changed are shown exactly as you wrote them.
- A box whose only name was an example in it, such as **name@example.com**, is now named after the label in its row, such as **Email**.
- When you attach a file right after picking a choice from a list, the choice is no longer lost from the recording.

### Fixes

- Fixed: the "Reconnecting to NodeBrain…" message could stay on screen even though the app was working, and live updates could stop after the background service restarted.

## 0.6.0 (2026-12-01)

### Use NodeBrain without AI

- Setup now starts by asking how you want to use NodeBrain. Choose **Just record and replay** and nothing is downloaded and nothing is connected: no AI model and no API key. You can add AI later from **Ask about this site** on the Dashboard.
- Choose **Add an AI assistant** to download the local AI, use an Ollama you already run, or enter an API key you already have.

### Recording

- Pop-ups and banners you closed while recording, such as a cookie notice, are listed when you review the recording. A ticked one is skipped on runs where it doesn't appear, instead of stopping the run. The ones that look like they appeared on their own start ticked.
- Questions you answered with buttons, such as Yes or No, are recorded as a choice, so you can give a different answer each run.
- If you clicked something twice because nothing seemed to happen the first time, the review lists it under **Done twice** and offers to drop the repeat, so runs don't do it twice.
- Choices picked from a list inside a panel on the page, such as HubSpot's Create Contact panel, are now recorded in the right place.
- The browser now closes cleanly after recording, so Chrome no longer asks "Restore pages?" the next time it opens.
- The recording window comes to the front straight away, instead of after a slow site finishes loading, which could pull you away from a second tab you had opened.

### Running workflows

- When you bring up a run's browser window, a blue pointer labelled **nodebrain** shows what the run is about to click, type into or choose, so you can follow along. It isn't drawn while the window is minimized, so runs you aren't watching are no slower. It goes away while you're using the window yourself, and it never appears in the run's pictures.
- After filling in a field, a run checks that the value took. If the site shows an error about it, the run stops and tells you, instead of carrying on.
- When you pick from suggestions that appear as you type, such as a state or a type of business, the run picks the suggestion that matches what you entered for that run, not the one you picked while recording.
- The last step is checked too. The run waits for the site to finish answering, and if the site refuses it, the run stops instead of being marked as finished.
- When a button is found but can't be used, because it's greyed out or covered, you can choose **I'll do this step myself**. Do it in the browser window, press **Done**, and the run carries on from the next step.
- When you show NodeBrain where something is while the site is on a different page than usual, your original step is kept and the new one is added as an alternative, so later runs work with either page.
- **Show me where it is** no longer accepts a click on the page background. For a step that picks a choice from a list, it only accepts a choice in a list, not something like the page's Next button, and tells you to open the list first if you need to.
- Runs no longer stop with "The browser is on a different page" on sites that put a record number in the address, such as a HubSpot contact, or for steps inside a panel on the page.
- If a list closed again before its choice was picked, the run opens it again before looking.
- A step that can't be clicked gives up sooner instead of waiting.

### Seeing what happened

- Each run keeps a picture of the page as it was when the run ended: a quote, a confirmation, or the error that stopped it. It opens first when a run didn't finish cleanly. A step that stopped gets a picture even when the run's window was minimized.
- Runs now say when they finished with steps left out (**Finished — steps left out**) or with steps you fixed along the way (**Finished — you fixed steps**). **Every step went through** shows only when that's true.
- A workflow appears in the list as soon as you save it.

### Privacy

- The app's fonts now come with it, so opening NodeBrain no longer contacts Google.
- A run that used a saved sign-in doesn't keep a final picture if its window was minimized, so no copy of a signed-in page is written to disk.

### Portable version

The portable version is discontinued. It could never update itself, so anyone using it stayed on the version they downloaded. Use the installer instead. It can install for just you, without admin rights.

## 0.5.1 (2026-11-14)

Fixes a bug where replay could pick the wrong option from a typeahead and report the run as finished. Typing a state and pressing Enter could land on whichever suggestion was still highlighted from a moment before. Replay now waits for the suggestion to match what was typed, and checks the field afterwards — if it doesn’t match, the run stops instead of carrying on.

Workflows are named from the site and what you did, instead of the page’s biggest text. Recordings were coming out called things like “Get the coverage you need. Nothing you don’t.”

You can delete a workflow now.

The list no longer reorders while a run is going, so a row doesn’t move under your cursor, and clicking a workflow that stopped opens that run with its message instead of a form that didn’t say what went wrong.

## 0.5.0 (2026-11-08)

Adds recorded workflows. Show NodeBrain a task you do on a website: do it once in your own browser, and it remembers the steps. Mark which entries change each run, and from then on you fill in a short form and press Run.

Replay happens in the background, so you can get on with something else. When a site needs you, it pauses and says so. When a button moves, it stops and asks you to point at the new one, then remembers.

Recording and replay run entirely on your machine.

The Dashboard is now your workflows and a chat about the site they’re on. Agent Studio has been removed, agents are no longer created by describing them, though existing ones still run on their schedules.

## 0.4.1 (2026-10-13)

Fixes auto-update, which has been broken since v0.3.0.

The update manifest pointed at a filename that didn't exist, so no installed copy has been able to update itself since May. Installers are now named consistently and the build enforces it.

Also adds anonymous usage statistics, opt-in and off by default. Existing users are asked once; nothing is sent unless you say yes.

## 0.4.0 (2026-09-20)

Setup no longer requires an API key, and the app guides you to your first agent.

### Getting started is easier

- **Run AI locally, no account needed.** Set up a private AI during onboarding — one download, nothing leaves your computer. Cloud providers still work if you prefer.
- **Guided API key setup.** If you'd rather use an online service, NodeBrain walks you through getting a free key and stores it for you.
- **Simpler onboarding.** The six-screen tour is gone. Setup ends with one button, and Agent Studio opens with examples you can click.

### Working with agents

- **Chat and Agent modes.** Chat answers questions; Agent builds and runs things.
- **Agents remember the conversation** — you can ask follow-up questions.
- **Responses stream as they're written**, with a model picker built into the input.
- **Agents read spreadsheets and Word documents** in addition to PDFs and text files.
- **Agents get names and icons** that reflect what they do.
- **Execution logs** group into per-run cards showing what happened and whether it worked.

### Fixes and hardening

- Integrations verify your credentials before showing as connected, with plain-language errors.
- Local Filesystem has a folder picker instead of typing a path.
- Web search is now free and needs no API key.
- Agents can only read files inside the folder you authorize.
- MCP integrations are pinned to specific versions so they can't silently change.
- Credentials are better protected from the integrations running alongside them.
- Interrupted tasks no longer sit stuck as "running".
- Faster startup, a splash screen instead of a blank window, and a smaller download.

### Notes

- **Optional usage data.** NodeBrain can send anonymous counts and error types — off by default, chosen during setup or in Settings. Never your prompts, files, or credentials.
- Code signing is still pending, so Windows may show a SmartScreen warning (More info → Run anyway).

## 0.3.8 (2026-07-04)

Polish and security-hardening release.

### Improvements

- **Redesigned execution logs.** The dashboard's execution logs now group into per-run summary cards — each showing the agent, a plain-language description of what the run did, its outcome (Success / Failed / Needs Approval / Running), and the time. Expanding a card shows the full task and the raw log trace. Live logs are unchanged.
- **Readable schedules on the node graph.** Scheduled agents now display their actual run time (e.g. "10:45 PM") instead of a generic "scheduled" label. Interval and weekday schedules are shown in plain language too.
- **No more terminal windows.** Starting an MCP server no longer flashes a console window on Windows, whether you're adding an integration or reopening the app.

### Security

- **Pinned MCP server versions.** The built-in integrations are now pinned to specific, known versions instead of always pulling the latest on launch. This prevents a compromised upstream package from being silently pulled into a running install. Versions are updated deliberately in each release.
- **Hardened credential vault.** MCP servers can no longer access the vault's master key or any stored credentials beyond the single credential they're given. The vault key is now removed from the environment before any integration starts.

### Notes

- If you store credentials in the vault, they continue to work — no action needed.
- Code signing is still pending, so the unsigned Windows build may show a SmartScreen warning (More info → Run anyway).
- All v0.3.7 fixes and features are included.

## 0.3.7 (2026-06-12)

Critical fix release — please update from v0.3.6.

### Fixes

- **Fixed a startup crash on fresh installs.** v0.3.6 failed to launch on a clean install due to a database migration error. New installs now start correctly.
- **Fixed the blank/empty screen on startup.** When integrations were configured, the backend spawned their MCP servers before reporting ready, which could exceed the startup timeout and leave the window blank. Integration loading now happens in the background after the app is ready, so startup is fast regardless of how many integrations you have. The app also recovers automatically if the backend takes longer than usual.
- **Scheduled and manual agents now wait for tools to finish loading.** Agents that run immediately after startup no longer risk executing before their integrations are ready.

### Notes

- If you're on v0.3.6, please update to v0.3.7 — v0.3.6 has a known startup issue.
- All v0.3.6 features (custom provider endpoints / LAN, local Ollama) are included.
- Code signing is still pending, so the unsigned Windows build may show a SmartScreen warning (More info → Run anyway).

## 0.3.6 (2026-06-11, pre-release)

### Features

- **Custom provider endpoints** — you can now set a custom Base URL on a provider, so you can point NodeBrain at any OpenAI-compatible endpoint, including an Ollama or other inference server on your LAN, instead of being locked to localhost.
- **Optional API key for Ollama** — the credential form now shows an optional Base URL field for Ollama instead of an API key field, and saves without a key.

### Fixes

- **Scheduled agents now use their current model.** Previously a scheduled agent could keep running with a stale model after you changed it (e.g. still requesting `llama3.2` after switching to another Ollama model); scheduled runs now re-read the agent's current settings at run time.
- **Custom Ollama model names are now used correctly** for requests instead of falling back to a default.

### Notes

- Code signing is still pending, so the unsigned Windows build may show a SmartScreen warning (More info → Run anyway).

⚠️ Known issue: v0.3.6 fails to start on a fresh install. Fix coming in v0.3.7 — please wait.

## 0.3.5 (2026-06-09)

### Fixes

- Agents created from chat now register with the scheduler immediately. Previously a newly created scheduled agent wouldn't fire until the app was restarted; scheduled agents now start running as soon as they're created.

### Notes

- Documentation updated with clearer data-flow and security details: orchestration, credentials, and memory stay local, while AI inference runs on whichever provider you configure.
- On Windows, connecting an integration opens a console window for that integration's server process. Keep it open while in use (minimizing is fine); auto-hiding is planned.
- NodeBrain is unsigned, Windows may show a SmartScreen warning. Click "More info" → "Run anyway." Source on GitHub.

## 0.3.4 (2026-06-02)

### Security

- **Backend now binds to localhost by default** — the API server is no longer reachable from your network unless you explicitly opt in for home-server use. Your data and credentials stay on your machine.

### Notes

- NodeBrain is unsigned — Windows may show a SmartScreen warning. Click "More info" → "Run anyway." Source on GitHub.

## 0.3.3 (2026-06-01)

### What's New

- **Refined Servers tab** — cleaner layout with an advanced custom-backend option and a preview of 24/7 + sync support coming soon.

### Fixes

- **Ollama-only setups now work end to end** — running fully local with no cloud API key no longer errors or misroutes to the wrong model.

### Notes

- NodeBrain is unsigned — Windows may show a SmartScreen warning. Click "More info" → "Run anyway." Source on GitHub.

## 0.3.2 (2026-05-29)

### Fixes

- **Fixed Ollama-only setup** — users running fully local with only Ollama (no cloud API key) could hit a "No API key found" error or get agents created with the wrong model. Local-only setups now work correctly end to end.

### Notes

- Unsigned build — SmartScreen may warn on first install. "More info" → "Run anyway." Source on GitHub.

## 0.3.1 (2026-05-28)

### What's New

- **Servers tab (Beta)** — preview of 24/7 home server support. Point NodeBrain's desktop app at a backend running on your own always-on hardware. Manual setup available now for power users; one-click install and secure mobile access coming in v1.0. Join the v1.0 waitlist right in the same tab.
- **Cleaner dashboard header.**

### Fixes

- **Fixed blank screen on launch (Windows)** — resolved a path-handling bug that stopped the app from loading after setup. If v0.2.0 didn't work for you, this release fixes it.
- **Custom installer icon now embedded correctly.**

### Notes

- NodeBrain is unsigned — Windows SmartScreen may warn on first install. Click "More info" → "Run anyway." Full source is on GitHub if you want to verify.
- The Servers tab backend-switching is Beta — tested for local use; remote home-server connection is functional but lightly tested. Feedback welcome.

## 0.3.0 (2026-05-25)

### What's New

- **Tutorial-style onboarding screen** — a clean welcome step-by-step walkthrough of all six tabs (Vault, Integrations, Templates, Dashboard, NodeGraph, Analytics) replaces the generic "Get Started" screen.
- **Cleaner dashboard header** — removed redundant logo and name; version stays in the title bar where it belongs.

### Fixes

- **Windows blank-screen-after-setup fixed** — a Node `path.isAbsolute` quirk on Windows caused the static server to treat every request as a path traversal attempt and serve `index.html` instead of asset bundles. The React app never booted. Now it does.
- **Custom installer icon embedded correctly** — fixed an electron-builder config flag that was skipping icon embedding, leaving installers with the default Electron icon.

### Known Issues

- NodeBrain is unsigned — Windows SmartScreen may show a warning on first install. Click "More info" → "Run anyway" to proceed. The full source is on GitHub.
- The Google Workspace integration still requires `@googleworkspace/cli` (`gws`) installed globally. All other integrations work out of the box.

## 0.2.0 (2026-05-05)

- **Desktop app** — NodeBrain now ships as a native Windows application with system tray support
- **PDF parsing** — agents can now read and process PDF files
- **Multi-agent coordination** — agents can delegate tasks to other agents
- **Custom MCP integrations** — add your own MCP servers directly from the Integrations tab
- **Secure vault** — the vault secret is now stored in the OS keychain (or an encrypted store file as fallback) and never written to a plaintext .env file

> Windows may show a SmartScreen warning on first launch since the app is currently unsigned. Click "More info" → "Run anyway".

NodeBrain is open source and local-first. All data stays on your machine.

## 0.1.0 (2026-03-19)

First public release of NodeBrain — a local-first AI agent platform where agents are created from chat, visualized as nodes in a graph, and execute real tasks via MCP tool calling.

### What's included

- **Agent Studio** — create persistent AI agents from natural language
- **Direct agent chat** — click any agent to open a dedicated chat context
- **NodeGraph** — visual graph with persistent layout, task history, and live status
- **MCP tool calling** — agentic loop with up to 15 tool iterations per task
- **RAG memory** — local vector embeddings via `@xenova/transformers`, zero API cost
- **11 integrations** — Telegram, GitHub, Slack, Notion, Brave Search, Local Filesystem, Gmail, Google Drive, Docs, Sheets, Calendar
- **8 AI providers** — OpenAI, Anthropic, Groq, Gemini, Mistral, Together, Fireworks, Ollama
- **Encrypted credential vault** — AES-256, auto-generated secret
- **Natural language scheduling** — converts plain English to cron expressions
- **Google OAuth** — user-owned credentials via GCP project

### Known limitations

- Google Workspace requires manual GCP project setup and `gws` CLI installed globally
- Brave Search and Slack use deprecated packages that still work but will be replaced in v0.2
- Tool calling reliability varies by provider — OpenAI and Anthropic work best
- No multi-agent coordination yet

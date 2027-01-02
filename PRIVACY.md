# Privacy

NodeBrain runs on your computer. Your workflows, spreadsheets, files, passwords, agents, task history, agent memory, and the pictures workflow runs save are stored there, and NodeBrain never sends them to us.

Some of that information does go to other services when you use it with them. A workflow types your details into the website it runs on, an API key goes to the service it belongs to, and a hosted AI provider gets what you ask it to work on. This page lists every connection NodeBrain makes:

- **Always:** a check for app updates
- **Only if you opt in:** anonymous usage statistics
- **Only if you use a feature:** the waitlist, downloads, AI providers, integrations, MCP servers, and a custom backend
- **Your workflows:** the websites you record, through your own Chrome or Edge

Every service you connect to can see your IP address, as with any internet connection.

---

## Always: the update check

Each time the installed app starts, it asks GitHub Releases whether there is a newer version. If there is, it downloads the update from GitHub and asks whether you want to restart now to install it.

The check includes a random ID that the updater creates on your computer. It is separate from the install ID used for usage statistics, and it isn't made from your name, your hardware, or anything else about you. The check contains none of your workflows, files, or saved data. There is no setting to turn it off.

---

## Only if you opt in: anonymous usage statistics

Statistics are **off by default**. Nothing is recorded for them or sent unless you say yes in the setup wizard, in the one-time question, or in **Settings → Share anonymous statistics**.

If you said yes in version 0.7.0 or earlier, NodeBrain asks you once more, because what is sent has changed. Nothing is sent until you answer. If you said no, you aren't asked again.

### What is sent

- That NodeBrain was open that day, and whether AI is turned on
- When a workflow is recorded: its number of steps as a range (such as 6–10), and whether it has file uploads, optional steps or dates
- When a run starts and ends: whether you started it yourself, how it ended, whether it has file uploads, optional steps or dates, and if it failed, a reason from a fixed list (such as `element_not_found`)
- For a spreadsheet: how it ended, whether the workflow has file uploads, optional steps or dates, and the number of rows in total, done, failed and unsure, as ranges, with failure reasons from the same list
- When you use repair or Watch this run
- With each of these: the date (not the time), the NodeBrain version, Windows 10, 11 or other, a random ID for the event, and a random install ID

The install ID is created when you say yes. It isn't made from your name, account or hardware. It is deleted when you turn statistics off or reset all data.

This is the full list of events and everything each one can say:

| Event | Field | Possible values |
|---|---|---|
| `app_active` | `ai_on` | `yes`, `no` |
| `workflow_recorded` | `steps` | `1-5`, `6-10`, `11-20`, `21-50`, `51+` |
| `workflow_recorded` | `uploads` | `yes`, `no` |
| `workflow_recorded` | `optional_steps` | `yes`, `no` |
| `workflow_recorded` | `date_steps` | `yes`, `no` |
| `run_started` | `kind` | `manual`, `other` |
| `run_finished` | `kind` | `manual`, `other` |
| `run_finished` | `result` | `finished`, `finished_with_skips`, `finished_with_fixes`, `failed`, `stopped` |
| `run_finished` | `reason` | `browser_not_found`, `browser_did_not_open`, `site_unreachable`, `window_missing`, `element_not_found`, `element_ambiguous`, `action_failed`, `choice_not_found`, `value_not_kept`, `date_unreadable`, `file_problem`, `unexpected_file_dialog`, `site_showed_error`, `saved_value_unavailable`, `needs_person`, `window_closed`, `stopped_by_person`, `no_steps`, `internal_error`, `none` |
| `run_finished` | `uploads` | `yes`, `no` |
| `run_finished` | `optional_steps` | `yes`, `no` |
| `run_finished` | `date_steps` | `yes`, `no` |
| `spreadsheet_started` | `rows` | `1`, `2-10`, `11-50`, `51-200`, `201-1000`, `1001+` |
| `spreadsheet_ended` | `result` | `finished`, `paused`, `stopped` |
| `spreadsheet_ended` | `done` | `0`, `1`, `2-10`, `11-50`, `51-200`, `201-1000`, `1001+` |
| `spreadsheet_ended` | `failed` | `0`, `1`, `2-10`, `11-50`, `51-200`, `201-1000`, `1001+` |
| `spreadsheet_ended` | `unsure` | `0`, `1`, `2-10`, `11-50`, `51-200`, `201-1000`, `1001+` |
| `spreadsheet_ended` | `uploads` | `yes`, `no` |
| `spreadsheet_ended` | `optional_steps` | `yes`, `no` |
| `spreadsheet_ended` | `date_steps` | `yes`, `no` |
| `spreadsheet_failures` | `reason` | `browser_not_found`, `browser_did_not_open`, `site_unreachable`, `window_missing`, `element_not_found`, `element_ambiguous`, `action_failed`, `choice_not_found`, `value_not_kept`, `date_unreadable`, `file_problem`, `unexpected_file_dialog`, `site_showed_error`, `saved_value_unavailable`, `needs_person`, `window_closed`, `stopped_by_person`, `no_steps`, `internal_error`, `none` |
| `spreadsheet_failures` | `rows` | `1`, `2-10`, `11-50`, `51-200`, `201-1000`, `1001+` |
| `feature_used` | `feature` | `repair_by_pointing`, `repair_mark_optional`, `watch_run` |

### What is never sent

Website addresses or names, field labels, anything you type, workflow names, file names or locations, spreadsheet contents, pictures, error messages, details of page elements, passwords, and anything about your agents or chats.

### How this is enforced

Every value is chosen from a fixed list built into NodeBrain. Counts are turned into ranges first. There is no field that can hold free text. NodeBrain checks each event again just before sending, and our server rejects anything not on the list.

Versions 0.7.0 and earlier sent different statistics, described in the PRIVACY.md that came with them. While those versions are still in use, our server accepts those too.

### When and where

Statistics wait in a file on your computer. They are sent about 1 minute after launch, every 30 minutes, and when you quit from the tray icon. If a send fails, NodeBrain tries again later. Your choice is checked before each send. They go over HTTPS to a server and database we control at Cloudflare, and aren't sold or shared. Cloudflare sees your IP address, as with any connection. We use it only to limit excessive requests, and don't store it in our database or request logs.

Statistics are kept for 12 months, then deleted. A cleanup runs every day.

### Turning it off

Turn off the switch in Settings. Sending stops, and unsent statistics and your install ID are deleted. Statistics already sent are kept until they are 12 months old, but can't be linked to you.

---

## Only if you use a feature

### The waitlist

If you type your email address on the **Servers** page and click **Notify me**, the address is sent to Formspree, a form service that collects waitlist sign-ups for NodeBrain. Nothing else you have saved in NodeBrain is sent with it. Formspree's privacy policy applies. If you don't click the button, NodeBrain never contacts Formspree.

### Downloads

These fetch files to your computer. They don't upload your data.

- **Agent memory model** (about 25 MB), from Hugging Face. Only if you use AI: in the background at launch, or the first time an agent needs it.
- **Web search package**, from npm. Only if you use AI: in the background at launch.
- **Other integration packages**, from npm, when NodeBrain first starts an integration you've connected.
- **Local AI engine** (Ollama), from NodeBrain's GitHub Releases, and **its model**, from Ollama's model library. Only if you set up local AI.

If you chose **Just record and replay** in the setup wizard, NodeBrain doesn't download the memory model or the web search package at launch. The update check still runs.

### AI providers

If you add a hosted AI provider (OpenAI, Anthropic, Groq, Gemini, Mistral, Together, Fireworks, or a custom endpoint), NodeBrain sends it your API key and what it needs to answer. A key you enter in the setup wizard is sent to its provider straight away, to check that it works.

- **Agents** send their instructions, your messages and tasks, relevant agent memory, and the results of the tools they use. If an agent reads a file or spreadsheet, what it reads is sent too.
- **Ask about this site** sends your question and the recent conversation, plus what NodeBrain knows about that site's workflows: the site's name and address, workflow names, steps, the names of the details they ask for, and when recent runs happened and how they ended. Steps can include fixed values you recorded, and a run's error message can quote text from the page or a choice that was made. Saved passwords and values marked secret are replaced with words such as "your saved password".

The provider's privacy policy applies. NodeBrain's developers don't receive any of this.

If you use Ollama on your computer, these prompts stay on your computer. Recording and replaying workflows uses no AI.

### Integrations

- **Telegram, GitHub, Slack, and Notion:** when you connect or test one, and when an agent uses it, your token and the content of the request go to that service. If Slack is connected, NodeBrain also contacts Slack at launch to look up which workspace your token belongs to.
- **Web search:** when an agent searches the web, its search words go to DuckDuckGo or Bing. If it opens a result, that website is contacted too.
- **Local Filesystem** works on your computer. What an agent reads through it goes to your AI provider, as described above.

### MCP servers you add

NodeBrain starts the MCP servers you add, or connects to them if you gave a web address, each time it launches. Agents send them the requests they make. A server can run on someone else's computer or make connections of its own, and NodeBrain doesn't control what it does with what it receives. Only add servers you trust.

### Links

Links in NodeBrain, such as the privacy policy or a service's page for making a token, open in your own browser when you click them.

### A custom backend

The **Servers** page has an advanced setting that points NodeBrain at a different backend address. If you change it to another computer, what you do in the app goes to that computer, including any passwords and keys you save in the Vault. By default the backend is on your own computer.

---

## Your workflows: the websites you record

When you record or run a workflow, NodeBrain opens your installed Google Chrome (or Microsoft Edge) with its own profile. The browser visits the sites in your workflow and sends them what the workflow enters, the same way as if you did it yourself. That includes details you type, values from your spreadsheet, files you attach, and the saved sign-in for that site. NodeBrain also loads the site's icon, from the site or wherever its page says the icon is.

NodeBrain doesn't send recordings, spreadsheets, or run results to us.

The browser also makes its own background connections to Google (or Microsoft), as it normally does: for example, checking for updates to its built-in components and safety lists. NodeBrain doesn't send anything over those connections and doesn't control what the browser sends.

### Files you attach in a workflow

When a workflow attaches a file to a page, the file is sent only to the site that workflow runs on, the same way it would be if you attached it yourself in your browser. NodeBrain doesn't read what's in the file, and doesn't send it anywhere else: not to an AI model, not to NodeBrain, and not into its logs.

NodeBrain only attaches a file you picked in its own file picker for that run. It never attaches a file named in a message, a chat or a typed path. It keeps the file's name with the run's details, so you can see which file a run used. Where the file was on your computer is kept in memory only while the run lasts, and is left out of every error message and log line.

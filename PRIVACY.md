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

Usage statistics ("telemetry") are **off by default**. Nothing is sent unless you turn them on.

### Consent

Telemetry is sent only after you grant consent, in the setup wizard, in **Settings → Share anonymous usage data**, or in the one-time question shown to people who installed NodeBrain before it had usage statistics. Until you choose, nothing is sent.

Some events are recorded before the wizard's consent step: the first launch, the launch itself, the setup steps you reach, and any early setup failure. They are held in memory only. If you grant consent, they are queued. If you decline, or close the wizard without finishing, they are discarded.

### What is sent

Each event contains:

- **Event name**, for example `app_launched`, `task_completed`, `onboarding_step`
- **Timestamp** of the event
- **Anonymous install ID**: a random UUID generated on first launch. It is not derived from your hardware, account, or any personal information.
- **App version**
- **OS and OS release**, for example `win32` and `10.0.26200`
- **Event properties**: counts, durations, true/false flags, and short category codes. Examples:
  - task duration and number of tool calls
  - number of agents, and number of runs in the last 7 days
  - which built-in integrations you have connected (for example `telegram`, `github`). Any other integration, including custom MCP servers and credentials with a provider name you typed yourself, is sent only as the word `custom`, never by its name. API keys for model providers (OpenAI, Anthropic, and so on) are not counted as integrations and are left out of this list.
  - model provider type (local or hosted)
  - whether a task ran in Dry-Run or Approval Mode
  - onboarding step reached, and days since install
  - error categories, sent as reason codes and setup stage. Error messages are never sent.

### What is never sent

- Prompts, task input, or task output
- Agent names, descriptions, or system prompts
- File paths
- Message contents
- API keys, tokens, or anything stored in the credential vault
- Integration configuration
- Workflow names, steps, or the websites they use
- Spreadsheets, files, or the details you enter for a run
- Agent memory, or the contents of the local database. Some of the counts above, such as the number of agents, are worked out from it on your computer.
- Pictures of web pages saved by workflow runs

### How this is enforced

All events pass through a scrubbing layer in the app before they are written to the queue:

- Each event type has an allowlist of property keys. Keys not on the allowlist are dropped.
- Keys such as `input`, `output`, `message`, `name`, `description`, `systemPrompt`, and `config` are blocked even if they are on an allowlist.
- Only primitive values are kept: numbers, booleans, and short strings. The one exception is a single key that may hold a short list of short strings (connected built-in integration names, or `custom`).
- Strings are dropped if they are longer than 100 characters or look like a file path, URL, email address, token, or opaque key.
- Dropped keys are recorded in the local log file (`nodebrain-log.txt`), and are not sent.

The receiving server repeats these shape and size checks and rejects anything outside them.

### When it is sent

Events are written to a queue file on disk (`telemetry-queue.jsonl` in the app data folder) and sent in batches:

- about 1 minute after launch
- then every 30 minutes while the app is running, including while it is in the system tray
- once more when you choose **Quit** from the tray icon, for up to 2 seconds

If a send fails, NodeBrain tries again later, waiting longer after each failure (up to about 6 hours). Events that have not been sent when the app closes stay on disk until the next launch. Consent is checked before each batch is sent, including the one at quit.

### Where it goes

Events go over HTTPS to a Cloudflare Worker and are stored in a Cloudflare D1 database. NodeBrain controls both. They are not shared with or sold to anyone else.

Your IP address is visible to Cloudflare as part of any HTTPS request. The Worker uses it only for rate limiting and does not store it in the database.

### Turning it off

Turn off **Settings → Share anonymous usage data**. Doing this:

- stops all sending
- deletes the local queue, including events that have not been sent yet

Events that were already sent are not deleted from the server. **Settings → Reset all data** also deletes the queue and sets consent back to "not chosen".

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

If you add a hosted AI provider (OpenAI, Anthropic, Groq, Gemini, Mistral, Together, Fireworks, or a custom endpoint), NodeBrain sends it your API key and what it needs to answer:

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

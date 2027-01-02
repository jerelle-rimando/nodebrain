# NodeBrain
**Record your work. Never do it again.**

<img width="3174" height="633" alt="Transparent_Github_Readme_Logo" src="https://github.com/user-attachments/assets/60c2952b-3f3d-4a88-83e3-2d23e7765fcd" />

NodeBrain is a free, open-source desktop app that records a repetitive task you do in your browser once, then does it for you. Everything runs on your own computer. AI agents are optional and nothing needs downloading to record and replay.

> ⚠️ **Windows users:** NodeBrain is currently unsigned. Windows SmartScreen may show a warning on first install. Click "More info" → "Run anyway" to proceed. NodeBrain is fully open source — you can review every line of code on GitHub.

Show NodeBrain a task you do on a website once, and it repeats it whenever you ask. Recording and replaying workflows needs no AI, no download and no API key. If you add AI, you can ask about a site's workflows in chat, and install agents from the Templates tab: they appear as nodes in a visual graph, run tasks on a schedule, and use external tools while you monitor everything in real time.

---

## Overview 🔎

NodeBrain records a task once and replays it for you, step by step, so you can see exactly what it does. AI agents are an optional layer on top.

Instead of opaque assistants or autonomous systems you cannot inspect, NodeBrain provides **transparent, controllable workflows** where every task, dependency, and integration is visible.

If you add AI, you can also run persistent agents that can:

- execute scheduled tasks using natural language (e.g. "every morning at 9am")
- interact with external APIs and tools via MCP (Model Context Protocol)
- remember context across tasks using local RAG (Retrieval-Augmented Generation)
- run structured workflows
- be monitored and modified in real time
- delegate tasks to other connected agents (up to 3 levels deep, unlimited width)
- pause before destructive actions when Approval Mode is enabled
- run in Dry-Run mode to simulate tool calls without side effects

**What "local-first" means here:** the NodeBrain app, your agent definitions, your encrypted credentials, your task history, your RAG memory, and the pictures your workflow runs save all live on your machine — there is no NodeBrain server between you, your agents, and your model provider. The only data NodeBrain's developers can receive is what you choose to send: optional anonymous statistics about workflow and spreadsheet runs, which are off by default and can only hold ranges and categories from a fixed list, and your email address if you join the waitlist on the Servers page (see [PRIVACY.md](PRIVACY.md)). However, the *AI reasoning itself* runs on whichever model provider you configure. If you use a hosted provider (OpenAI, Groq, Anthropic, Gemini, Mistral, Together, Fireworks), your prompts and any file or task content the agent processes are sent to that provider's API to be processed, exactly as if you used their app directly. If you want inference to stay entirely on your machine, use **Ollama**, which runs locally with no external API calls. See [Security & Architecture Philosophy](#security--architecture-philosophy-) for the full data-flow picture.

---

## Getting Started

### Prerequisites

- Nothing, to record and replay workflows: that part never uses AI, and needs no download and no API key.
- For the AI assistant and agents: an API key from any supported provider (OpenAI, Groq, Anthropic, Gemini, Mistral, etc.), or local AI — the setup wizard can download it for you (about 2.5 GB), or use your own [Ollama](https://ollama.com) if it's already running

### Installation (Recommended)

NodeBrain is currently unsigned. Windows may show a SmartScreen warning — click "More info" → "Run anyway" to proceed. The full source code is on GitHub if you want to verify it yourself. Download from the **Releases** tab.

- **NodeBrain-Setup-0.7.0.exe**  
  Installs NodeBrain on your system.

### Installation (Development)

Building from source requires [Node.js](https://nodejs.org) 20 or higher. Clone the repository and install dependencies for all three parts of the project.
```bash
git clone https://github.com/jerelle-rimando/nodebrain.git
cd nodebrain
```
```bash
npm install
npm install --prefix backend
npm install --prefix frontend
npm ci --prefix vendor/npm-runtime --ignore-scripts
```

The last line fetches the pinned npm that packaged builds ship for the built-in integrations. `npm run install:all` runs all three `--prefix` installs.

### Configuration

Copy the example environment file.

**Mac/Linux:**
```bash
cp backend/.env.example backend/.env
```

**Windows:**
```bash
copy backend\.env.example backend\.env
```

> ✅ `VAULT_SECRET` is auto-generated on first run and saved to your `.env` automatically. You do not need to set it manually.

### Running
```bash
npm run dev
```

This starts both the backend (port 3001) and frontend (port 5173) simultaneously. It runs the backend from its source, for development. The compiled backend (`npm start` or pm2 in `backend/`) only answers the NodeBrain desktop app that starts it and refuses everything else, so don't run it on its own.

Open your browser and go to:

http://localhost:5173

### First Time Setup

The first time you open NodeBrain, the setup wizard asks how you want to use it:

- **Just record and replay** — nothing is downloaded and nothing is connected. You can add AI later from **Ask about this site** on the Dashboard.
- **Add an AI assistant** — downloads the local AI (about 2.5 GB), uses an Ollama you already run, or takes an API key you already have.

> ⏳ **First run note:** if you use AI, NodeBrain downloads a ~25MB local embedding model (used for agent memory) and the web search integration's server from npm in the background. The app starts immediately and this only happens once. If you chose **Just record and replay**, neither is downloaded until you turn AI on.
> Other MCP integrations download their servers from npm on first use, which may take a moment and requires an internet connection the first time each integration is used.

1. On the **Dashboard**, press **Record** and do a task once in your browser. NodeBrain saves it as a workflow you can run again with new details. No AI is involved in recording or running workflows.
2. If you use AI, ask about a site's workflows in **Ask about this site** on the left of the Dashboard. To use an online AI service instead of the local one, add its API key in the **Vault** tab (shield icon)
3. Click the **Integrations** tab (plug icon) to connect external services like Telegram, GitHub, Slack, Notion, and more
4. To add an AI agent, install one from the **Templates** tab; it appears on the **NodeGraph** tab. Agents need AI set up
5. Click your agent on the graph to see its settings and task history, run a task, or press the chat button to talk to it directly

> 💡 **Note on running actions:** NodeBrain currently performs tool actions (sending messages, reading files, etc.) through **agents**. Open an agent on the NodeGraph and give it the task directly, from its panel or its chat.

### Supported AI Providers

NodeBrain is model-agnostic and works with any of the following out of the box:

- OpenAI (GPT-4o, GPT-4o-mini, etc.)
- Groq (GPT-OSS-120B, Mixtral, Gemma)
- Google Gemini (Gemini 2.0 Flash, etc.)
- Anthropic (Claude Sonnet, Claude Haiku, etc.)
- Mistral
- Together AI
- Fireworks AI
- Ollama (fully local, no API key needed)

> 💡 **For best tool calling performance**, OpenAI GPT-4o or Anthropic Claude are recommended.
> Groq works but may require more explicit prompts for complex tool use.

### Security Notes

- `VAULT_SECRET` is auto-generated with 32 cryptographically random bytes on first run
- The vault key is read once at startup, held in memory, and removed from the process environment before any integration starts — MCP servers cannot read it or decrypt your stored credentials
- All API keys are encrypted with AES-256 before being stored locally
- Your agent definitions, credentials, task history, RAG memory, and workflow-run pictures are stored only on your machine and are never sent to NodeBrain. Data leaves your machine in these cases: workflows enter your details into the websites they run on; when you use a hosted provider, the content your agents process, and the workflow details that **Ask about this site** uses, are sent to that provider's API; integrations and MCP servers you add send data to their own services (e.g. a Telegram message goes to Telegram's API); if you join the waitlist, your email address is sent to Formspree; and, only if you opt in, anonymous statistics (how many steps and rows as ranges, how runs ended and a failure category, features used, whether AI is on, the date, app version, Windows version, and a random install ID) are sent to NodeBrain. They are off by default and never include websites, names, anything you type, files, spreadsheet contents, or credentials. The app also checks GitHub for updates at launch. [PRIVACY.md](PRIVACY.md) lists every connection. Use Ollama if you need inference to stay fully local.
- The database is stored at `%APPDATA%\NodeBrain\data\nodebrain.db`. It is never inside the install directory.
- When a workflow run ends, NodeBrain saves a picture of the page as it was then. If a step stops while the browser window is showing, it also saves a picture of that step. The pictures go in `%APPDATA%\NodeBrain\data\workflow-runs`. They are ordinary, unencrypted PNG files and can show the details you entered on the site. A password never shows as readable text in them: a password box is either blank or shows dots. Runs usually happen in a minimized window, which Chrome won't take a screenshot of, so in that case NodeBrain first saves a copy of the page there as an MHTML file (`final.png.mhtml`), draws the picture from that copy, and then deletes it. While it exists, the copy holds the page's text, markup and images. It does not hold values typed into form fields, and Chrome leaves out hidden form fields. It does hold any value the site itself writes into the page markup, which on some sites includes a password field, so no copy is made in a run that used a saved sign-in, and a minimized run of that kind has no final picture. If NodeBrain is closed during the second or so a copy exists, it is deleted the next time NodeBrain starts. No picture or copy is taken once the run has shown a saved secret other than a masked password. Deleting a workflow deletes everything saved for its runs, and **Settings → Reset all data** deletes all of it.
- On Windows, uninstalling asks whether to also remove the downloaded local AI model and engine (`%LOCALAPPDATA%\NodeBrain`, kept by default) and your workflows, run pictures, saved passwords and site sign-ins (`%APPDATA%\NodeBrain` plus the vault key in Credential Manager, kept by default). Updates never remove either.
- Never commit your `.env` file — it is already in `.gitignore`

### ⚠️ Local Filesystem Integration Warning

The Local Filesystem integration gives agents direct read and write access to a folder on your machine. **Only point it at a specific folder you intend agents to access** — never use a root path like `C:\`, `C:\Windows`, or `~`. Agents operating on system directories can cause irreversible damage. You are solely responsible for the path you configure.

### Disclaimer

NodeBrain is provided **as-is** with no warranty of any kind, express or implied. The authors and contributors are not liable for any damages, data loss, or unintended consequences arising from the use of this software. You are responsible for your own API keys, credentials, and the actions your agents take. Use at your own risk.

---

## Core Interface 🤖

NodeBrain is built around several primary systems:

### Dashboard ⚙️
The home screen. On the left, **Ask about this site**: a chat that knows one website's workflows, whose header picks which site you are looking at. It starts folded away if you chose not to use AI. On the right, the workflows you have recorded on that site: run them, follow a run, or fix one that stopped.

### NodeGraph 🌐
Visualize agents and their execution status in a live graph interface. Each agent's panel has a chat button that opens a conversation with that agent beside the graph. The Logs button groups every agent run into a summary card showing what it did and whether it succeeded. Click any node to open a detail panel showing agent configuration, task history, and a direct run interface. Node border colors reflect live status — purple for running, red for error. Scheduled agents display their next run time directly on the node.

### Credential Vault 🔒
Securely store and manage encrypted API keys for AI providers and integrations. Launch at startup, anonymous statistics, and reset all data are in the Settings tab.

### Integrations 🔌
Connect external services so your agents can take action in the world. Each integration shows connection status, what tools it unlocks, and step-by-step setup instructions.

### Templates 📋
Install curated agent teams with one click, or import your own agent configurations as JSON files. Export any agent or team from the NodeGraph as a shareable template.

### Analytics 📊
Track token usage, estimated cost per agent, task success rates, and activity over time. Helps you monitor spend and identify which agents run most frequently.

---

## Integrations

NodeBrain supports the following integrations and their agent-accessible tools:

| Integration | Tools | Status |
|---|---|---|
| Telegram | Send messages, photos, documents, get chat info | Ready |
| GitHub | List repos, create issues, open PRs, read files | Ready |
| Slack | Send messages, list channels, upload files | Ready |
| Notion | Read/write pages, query databases | Ready |
| Web Search | Web search, fetch article content (no API key required) | Ready |
| Local Filesystem | Read/write files, list directories | Ready |

Built-in integrations are pinned to specific, tested package versions — they do not silently pull new code from npm on launch. Versions are updated deliberately in each NodeBrain release.

You can also connect **any custom MCP server** via the Integrations tab by providing its install command. Custom servers may run locally (via `npx`, `uvx`, or `node`; these need [Node.js](https://nodejs.org) or, for `uvx`, [uv](https://docs.astral.sh/uv/) installed — the built-in integrations don't) or connect to a remote host if you provide an HTTP(S) URL. Remote servers execute on someone else's infrastructure, not yours — only add servers from sources you trust.

---

## RAG Memory

Every agent has access to a local vector memory system powered by `@xenova/transformers` and `vectra`. Embeddings are generated entirely on your machine using the `all-MiniLM-L6-v2` model — no API calls, no cost.

When an agent runs a task, relevant context is automatically retrieved from its memory and injected into the system prompt. This means agents remember previous context without you having to repeat yourself.

---

## MCP Tool Calling

NodeBrain implements the **Model Context Protocol (MCP)** for tool execution. Built-in integrations are spawned as local child processes over stdio — the server code runs on your machine, using your own credentials, and talks directly to the service. Custom MCP servers may also connect to a remote host over SSE if you supply an HTTP(S) URL; in that case the server runs on external infrastructure rather than your machine.

When an agent runs a task, it executes in an agentic loop:
1. Query local RAG for relevant context
2. Call the configured AI model with the available tools listed
3. Execute any tool calls the model requests, via the MCP server
4. Feed results back to the model
5. Repeat until the model returns a final answer

To prevent runaway execution, a task stops after 30 steps of this loop by default. Each agent's **Max steps per run** setting can change that, up to 100.

---

## Natural Language Scheduling

Agents can be scheduled using plain English. NodeBrain converts natural language to cron expressions automatically:

- "every morning at 9am" → `0 9 * * *`
- "every hour" → `0 * * * *`
- "every Monday" → `0 9 * * 1`
- "every weekday at 8am" → `0 8 * * 1-5`
- "every 30 minutes" → `*/30 * * * *`

Scheduled agents run only while NodeBrain is running. Use the "Launch at startup" toggle in Settings so agents resume automatically after a reboot.

---

## Who NodeBrain Is For 👤

NodeBrain is designed primarily for:

- solo developers
- technical builders
- automation enthusiasts
- AI workflow designers

If you want automation you can watch and correct, rather than a black-box assistant, NodeBrain is built for that.

---

## Why NodeBrain Is Open Source 🌎

Open sourcing the project provides several important benefits:

- **Community contributions** – developers can improve the system through fixes, features, and documentation.
- **Easy experimentation** – anyone can run NodeBrain locally without relying on a central server.
- **Demand validation** – community activity shows how people use and value the tool.
- **Finding collaborators** – active contributors often become long-term collaborators or maintainers.

---

## Local-First Architecture 📍

NodeBrain's orchestration runs entirely on your machine and does not require a hosted NodeBrain service: your agents, credentials, task history, scheduling, built-in MCP servers, and RAG memory are all local. What is *not* necessarily local is AI inference — that runs on whichever model provider you connect in the Credential Vault. With a hosted provider, prompt and task content is sent to that provider; with Ollama, inference stays on your machine too. Custom MCP servers you add yourself may also be remote if you point them at an HTTP(S) URL.

Future versions may support web or hosted environments — see [Security & Architecture Philosophy](#security--architecture-philosophy-) for the reasoning behind starting local-first.

---

## Known Limitations 🚧

- **Programs already running as you** — only NodeBrain's own app can use its local API: other programs, other Windows accounts and web pages are refused (see [SECURITY.md](SECURITY.md)). But a program already running under your Windows account can read NodeBrain's memory or its files directly, and nothing inside the app can stop that. Don't run software you don't trust on the account you use NodeBrain on.
- **Attaching files** — a workflow attaches one file per upload step, even when the site's upload box takes several. Files dragged onto a page while recording aren't recorded: click the upload area and choose the file instead. Some sites open a kind of file picker NodeBrain can't fill in; for those, choose **Attach it later** on the run form.
- **Ask about this site can't act** — the Dashboard's chat explains a site's workflows and how its runs went, but it can't run, record or fix a workflow, or use tools. Tool actions run through agents: open one on the NodeGraph and give it the task from its panel or its chat.
- **Tool calling reliability** — varies by AI provider. OpenAI GPT-4o and Anthropic Claude have the most reliable tool calling. Groq works but may need explicit prompts for complex tool use.
- **Agent delegation depth** — agents can delegate to sub-agents up to 3 levels deep. Wider delegation (1 parent to many children) is unlimited.
- **Local only** — no cloud deployment, no mobile, no collaboration features yet. Cloud version is planned.
- **Scheduled agents require the app to be running** — use the "Launch at startup" toggle in Settings so agents run automatically after reboot.
- **Environment inheritance** — MCP servers currently inherit the backend's environment variables. The vault key and database path are removed before any server starts, so stored credentials are protected. However, unrelated secrets you may have set in your own system environment (e.g. a global `OPENAI_API_KEY`) are still visible to a server you connect. Restricting this to a minimal allowlist is planned. Only connect MCP servers you trust.
- **Dependency and supply-chain risk** — NodeBrain relies on third-party npm packages (including the MCP SDK, OpenAI SDK, and Anthropic SDK) and launches integration MCP servers via `npx`. Built-in integrations are pinned to specific versions to prevent silent upstream changes, but a compromise of any upstream package could still expose data or credentials. If you ever suspect a dependency has been compromised, rotate all credentials stored in the Vault immediately, and keep dependencies updated and monitored (e.g. via Dependabot and npm advisories).
- **Deprecated Slack package** — still works but will be replaced when Slack's official stdio MCP server is available.

---

## Security & Architecture Philosophy 🔐

MCP introduces real security concerns in centralized deployments — unauthorized access, over-privileged servers, and prompt injection are legitimate risks when multiple users share infrastructure.

NodeBrain's local-first architecture mitigates many of these risks by design:

- Built-in MCP servers run on your own machine with your own credentials, over a local stdio connection — there is no remote MCP host for the integrations NodeBrain ships
- No NodeBrain server or shared infrastructure handles your agents, credentials, or task data, significantly reducing the external attack surface. The only NodeBrain-operated server is the one that receives the opt-in anonymous statistics, and nothing else
- Your agents only have access to what you explicitly connect in the Vault
- The vault's master key is removed from the environment before any MCP server starts, so a server cannot decrypt your stored credentials
- Built-in integration packages are pinned to specific versions, so a compromised upstream release is not silently pulled in on launch
- Only NodeBrain's own app can use the local API: requests must be addressed to the backend by its own name, come from no web page or from the app's own page, and carry a key the app makes at every launch. Other programs, other Windows accounts and web pages are refused (see [SECURITY.md](SECURITY.md))

**Where your data goes (be aware):**

- **AI inference** — with a hosted provider, your prompts and the content your agents process are sent to that provider's API. With Ollama, inference is fully local.
- **Integrations** — by design, integrations send data outward to their own services (Telegram messages to Telegram, commits to GitHub, etc.) using the tokens you provide.
- **Integration servers** — integration MCP servers are downloaded from npm and run via `npx` when first started. Web search starts at launch if you use AI; the others start once you connect them. NodeBrain ships integrations from well-known publishers, but these are third-party packages executing on your machine with access to the environment they're given. Only connect integrations you intend to use, and only add custom MCP servers from sources you trust.
- **Anonymous statistics (opt-in)** — off by default. If you say yes, in the setup wizard, the one-time question or Settings, NodeBrain sends ranges and categories about workflow and spreadsheet runs to a Cloudflare Worker and D1 database controlled by NodeBrain. Every value comes from a fixed list, so websites, names, what you type, files and spreadsheet contents can't be included. Turning it off stops sending and deletes unsent events and the install ID. Sent events are deleted after 12 months. See [PRIVACY.md](PRIVACY.md).
- **Custom and remote servers** — a custom MCP server you add may run locally or, if you supply an HTTP(S) URL, on a remote host. Some locally-run servers are also thin clients that forward your tool calls and credentials to a third-party cloud. Check what a server actually does before connecting it.

Running locally isn't a temporary limitation — it's a deliberate architectural choice. MCP is still evolving, and the security model for multi-user, web-based deployments is not yet fully mature.

By building local-first, NodeBrain avoids many server-side and multi-tenant risks that centralized agent platforms face today, while keeping control in the hands of the user.

When MCP security patterns for web deployments mature, NodeBrain is designed to evolve in that direction — but starting local-first ensures a stronger foundation rather than retrofitting security later.

For now, local-first prioritizes control and safety: your keys, your machine, your agents.

> ⚠️ **Third-party MCP servers:** NodeBrain ships integrations from an official vendor package (Notion) and Anthropic's reference MCP servers (GitHub, Slack, Filesystem), plus third-party community packages: IQAi's Telegram server (unofficial) and the web search server (an unofficial package that scrapes public search engines locally — no API key or account required). All run locally on your machine. Third-party MCP servers added by users or contributors are not audited. Only use MCP servers from sources you trust.

> ⚠️ **Network deployment:** NodeBrain is designed for localhost use only. Deploying to a networked environment without authentication, rate limiting, and input sanitization introduces significant security risks.

---

## License 🛡️

This project is licensed under the **GNU Affero General Public License v3 (AGPL-3.0)**.

### Why AGPL?

The AGPL ensures that improvements to the software remain open and benefit the community, even when the software is run as a hosted service.

In simple terms:

If you modify NodeBrain and make it available over a network (for example as a SaaS), those modifications must also be made open source.

This keeps the ecosystem fair while still allowing anyone to:

- use the software
- study the code
- modify it
- contribute improvements

---

## Commercial Licensing 💼

NodeBrain is licensed under AGPL-3.0 for open source use. This means you can use, modify, and distribute NodeBrain freely as long as you open source your modifications under the same license.

If you want to use NodeBrain in a commercial product or hosted service without open sourcing your modifications, a separate commercial license is available.

Contact Jerelle Rimando at **https://www.linkedin.com/in/jerellerimando/** for commercial licensing inquiries.

---

## Contributing 🤝

Contributions are welcome.

If you'd like to help improve NodeBrain:

- open an issue for bugs or ideas
- submit pull requests for improvements
- help expand documentation

Community collaboration is a core part of how this project evolves.

---

## Legal ⚖️

This software is provided without warranty. The developers of NodeBrain accept no liability for damages, data loss, security breaches, or unintended agent behavior. By using NodeBrain you agree that you are solely responsible for how you configure and run it, including any API costs incurred, any data accessed by agents, and any actions taken by integrations you connect.

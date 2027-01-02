# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| 0.7.x | ✅ Active |

Only the latest release receives security updates. Older versions are not patched.

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub Issues.**

If you discover a security vulnerability in NodeBrain, report it privately through one of these channels:

- **GitHub Private Vulnerability Reporting** — go to the Security tab of this repo and click "Report a vulnerability"
- **Email** — send details to the maintainer directly via GitHub profile contact

### What to include in your report

- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Any suggested fixes if you have them

### What to expect

- Acknowledgment within 48 hours
- Status update within 7 days
- Credit in the release notes if you want it

---

## Scope

The following are considered in scope for security reports:

- Credential vault encryption weaknesses
- Authentication or authorization bypasses
- Remote code execution via agent task input
- MCP server sandbox escapes
- API key exposure through logs or responses
- Path traversal in the filesystem integration

The following are out of scope:

- Vulnerabilities in third party MCP server packages
- Issues requiring physical access to the machine
- Social engineering attacks
- Vulnerabilities in AI model providers themselves

---

## Security Architecture

NodeBrain is a local-first application. Understanding the security model helps contextualize reports:

- All credentials are encrypted with AES-256 before storage
- `VAULT_SECRET` is auto-generated with 32 cryptographically random bytes on first run
- The local API answers only NodeBrain's own app. The backend listens on 127.0.0.1 only, and every request must:
  - be addressed to it by its own name (`Host` is `127.0.0.1:<port>` or `localhost:<port>`), which stops a web page that points its hostname at your computer (DNS rebinding);
  - come either from no web page or from NodeBrain's own page, at its exact address, which stops other websites and pages served from another `localhost` port;
  - carry a key made fresh at every launch. The app hands it to the backend over a private channel between the two processes, never through environment variables or logs, and adds it to the app's own requests below the page, so the page's code never holds it. Without the key, the backend refuses every request except its health check.
- The installed app fails closed: if the backend didn't get the key, it refuses every request. Only a developer running the backend from its TypeScript source (`tsx`) skips the key check, and it logs a warning when it does.
- `NODEBRAIN_BIND_HOST` can only name this computer. Any other address is ignored, with a warning, and the backend stays on 127.0.0.1.
- Agent and task data is transmitted only through API calls agents make to the configured model provider and connected integrations. Separately, if the user opts in (off by default), anonymous statistics about workflow and spreadsheet runs are sent to a NodeBrain-controlled Cloudflare Worker; every value comes from a fixed list, so they can't hold websites, names, typed values, file paths, or credentials. The backend hands them to the app over the same private channel, so no other program can add any. See [PRIVACY.md](PRIVACY.md)
- The filesystem integration is sandboxed to a user-defined path enforced by the MCP server

---

## Known Limitations

These are known security considerations that are accepted in the current release and will be addressed in future versions:

- Agent task prompts are not sanitized — prompt injection is theoretically possible in multi-user or networked deployments. In the default localhost-only configuration this is low risk since only the local user sends input.
- No rate limiting on the local API
- The local API's key stops other programs and web pages, and other Windows accounts on the same computer. It can't stop a program that is already running as you: such a program can read NodeBrain's memory or its files directly (the database, and the vault key in Windows Credential Manager). Nothing inside the app can prevent that. Keep unknown software off the account you use NodeBrain on.
- The filesystem integration path is user-controlled — misconfiguration can expose sensitive directories
- MCP server packages are third party and their security is not audited by NodeBrain maintainers
- Workflow runs save pictures of the web page (the page when the run ended, and a step where the run stopped) under `%APPDATA%\NodeBrain\data\workflow-runs`. They are unencrypted PNG files that any program running as your user can read, and they can show details you entered on the site, such as names, addresses or policy numbers. Passwords appear only as blank boxes or dots. No picture is taken once a saved secret has been shown on the page, and no copy of the page is ever written to disk after a saved sign-in was used. The pictures stay until you delete the workflow or reset all data.

---

## Disclaimer

NodeBrain is provided as-is with no warranty. The maintainers are not liable for damages arising from security vulnerabilities, misconfigurations, or unintended agent behavior. Users are responsible for their own deployment and configuration.

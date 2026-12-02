<p align="center"><img src="ui/gemini_code_ui/assets/logo.png" width="112" alt="gemini-code logo"></p>

# gemini-code

A Claude-Code-style coding agent that runs on the **Gemini web UI**, for people who have
a Gemini web subscription but no Gemini API or CLI access. Use it in the terminal, or as
a [desktop app](#desktop-app).

It drives a real, logged-in Chrome tab with Playwright: your prompt goes into the
composer, Gemini's reply is parsed back out, and any tools it asks for run
**locally on your machine**.

```
✻ gemini-code — Claude-Code-style agent on the Gemini web UI

  cwd     my-project
  model   Flash
  context project tree (41 lines), GEMINI.md, 1 doc (README.md)
  tools   read_file, write_file, run_bash, list_files, remember, fetch_url, delegate_tasks, update_plan
  workers up to 3 parallel Gemini tabs
  mode    orchestrator — main tab plans & validates, workers implement

› read package.json and tell me the version
⏺ read_file(package.json)
  ⎿ 26 lines (738 B)

The version is 0.1.0.
```

---

## Read this first

- **This automates a consumer web UI, not a sanctioned API.** Google's terms don't
  cover scripted use of the Gemini web app the way they cover the API/CLI. Keep it
  to low-volume personal use on your own logged-in session.
- **It does not bypass anything.** Google blocks sign-in from automated browsers on
  purpose. Rather than defeat that, this tool never automates the login: *you* open
  a normal Chrome window and sign in by hand, and it attaches afterwards (see
  [Why login is manual](#why-login-is-manual)). There is deliberately no stealth,
  fingerprint-spoofing or detection-evasion code here, and please don't add any.
- **It runs shell commands and writes files on your machine.** Every write, shell
  command and network request asks for a y/N first. Read them.
- **Expect selector drift.** It depends on Gemini's DOM. When Google redesigns,
  [`src/driver/selectors.ts`](src/driver/selectors.ts) is the one file to fix.

## Install

**One command. Nothing to clone, nothing to build.**

macOS / Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/Muruganandham18/gemini-code/main/install.sh | bash
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/Muruganandham18/gemini-code/main/install.ps1 | iex
```

The installer checks your Node and Chrome, fetches the latest release (or builds
from source if none is published yet), installs to `~/.gemini-code/app`, and puts
`gemini-code` on your PATH. No sudo, no admin rights.

> Two files rather than one because `curl | bash` and `irm | iex` are different
> shells that can't read the same script — Claude Code splits them the same way.

> **Running a local copy of the script instead?** `irm` fetches a *URL*, so
> `irm .\install.ps1` fails with "Invalid URI". For a file already on disk just
> run it: `.\install.ps1` (PowerShell) or `bash install.sh`.

Then just run it in any project:

```bash
cd ~/code/my-project
gemini-code
```

### Requirements

| Requirement | Why | Check |
| --- | --- | --- |
| **macOS, Linux or Windows** | Chrome launching and clipboard paste are implemented per platform | — |
| **Node.js 20+** | ES modules, built-in `fetch` | `node -v` |
| **Google Chrome** | the agent drives a real Chrome | — |
| **A Gemini account** | you sign in once, by hand | — |

On an older Node, [nvm](https://github.com/nvm-sh/nvm) is the quickest fix:
`nvm install 20 && nvm use 20`.

> **No browser download.** Unlike most Playwright projects, this needs no
> `npx playwright install` — it drives the Chrome you already have, and the test
> suites do too. A clean install is ~55 MB.

### Other ways to install

```bash
npm install -g gemini-code          # from npm
```

From source, for hacking on it:

```bash
git clone https://github.com/Muruganandham18/gemini-code.git
cd gemini-code
npm install
npm run build
npm link            # symlinks the CLI to your checkout
```

`npm link` points at your checkout, so `git pull && npm run build` updates it in
place.

### Updating

```bash
curl -fsSL https://raw.githubusercontent.com/Muruganandham18/gemini-code/main/install.sh | bash
```

Re-running the installer replaces the installed copy.

### Uninstalling

```bash
rm -f ~/.local/bin/gemini-code   # the launcher (installer route)
npm unlink -g gemini-code        # if you installed from source
rm -rf ~/.gemini-code            # app + Chrome profile (this signs you out)
```

On Windows: delete `%USERPROFILE%\.gemini-code` and remove its `bin` folder from
your PATH.

### Where things live

| Path | What | Commit it? |
| --- | --- | --- |
| `~/.gemini-code/app` | the installed program | n/a |
| `~/.gemini-code/profile` | Chrome profile — **holds a live Google session** | **never** |
| `<project>/GEMINI.md` | durable project memory | yes, if useful |
| `<project>/GEMINI-PLAN.md` | in-flight task journal | usually not |
| `<project>/.gemini-code-tmp/` | attachments, screenshots, undo snapshots | no |

Add to the `.gitignore` of any project you run it in:

```gitignore
.gemini-code-tmp/
GEMINI-PLAN.md
```

### Using your Gems

If you keep a Gem for a project — its conventions, its architecture, the decisions
you'd otherwise re-explain every session — point gemini-code at it:

```bash
gemini-code --gem "Kite 2"          # by name (a unique part of the name is enough)
gemini-code --gem coding-partner    # or by the id in the Gem's URL
GEMINI_CODE_GEM="Kite 2" gemini-code
```

The Gem is a **reference, not the driver**. The coding conversation stays an ordinary
Gemini thread, and the agent gets one extra tool:

```
ask_gem(question) -> what the Gem says
```

It uses that when it needs background the files can't tell it — how something is
normally done here, why a thing is the way it is, which approach fits. The Gem answers
in its own tab, keeps its history across questions, and never sees your working tree or
runs anything. The tool's description says so plainly, so the agent reads the code for
facts about the code and asks the Gem for the reasoning around it.

That separation is deliberate. A Gem's instructions shape every reply, so running the
whole loop inside one means the Gem is also responsible for following the tool protocol
— and a conversational Gem answers with prose where a tool call was asked for, costing
nudge turns. Consulting it keeps each side doing what it's good at.

If you do want the old behaviour, ask for it:

```bash
gemini-code --gem "Kite 2" --gem-mode inside
```

Mid-session, `/gems` lists the account's Gems, `/gem <name>` points `ask_gem` at one and
`/gem off` stops using it. Both start a fresh thread, since the tool list changes.

Worth knowing:

- **Workers share the one Gem tab.** Questions are queued, so parallel workers can't
  interleave two prompts in the same thread.
- **The tab opens on first use** and closes with the session, so a Gem you never ask
  anything costs nothing.
- **A failed consult isn't fatal** — the agent is told to carry on from the files.
- **An ambiguous name is refused, not guessed.** "Kite" with both "Kite 2 Backend" and
  "Kite 2 Frontend" on the account lists both instead of picking one.
- **In `inside` mode a new thread stays in the Gem.** Gems live in the URL, so the UI's
  own "New chat" would quietly drop out of one; `/clear` re-enters it.

### Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `command not found: gemini-code` | `~/.local/bin` isn't on your PATH — the installer prints the line to add |
| `Couldn't attach to Chrome on port 9222` | Chrome isn't up: `gemini-code open-chrome`, sign in, retry |
| `Your Gemini session is signed out` | Session expired: `gemini-code login` and sign in |
| "this browser or app may not be secure" | You tried signing in inside an automated browser — use `gemini-code open-chrome`, which opens a normal one |
| Nothing sends / `no new response ever appeared` | Gemini's markup changed; recalibrate [`src/driver/selectors.ts`](src/driver/selectors.ts) |
| Replies but takes no action | Protocol drift in a long thread — `/clear` starts a fresh one |
| Windows: commands fail on `ls`, `rm -rf`, `grep` | No Git Bash found, so they ran in cmd.exe. Install [Git for Windows](https://git-scm.com/download/win) or set `GEMINI_CODE_SHELL` |
| `Couldn't use Gem "..."` | Check the exact name with `/gems` — the id from the Gem's URL works too |
| `edit_file`: "that text isn't in ..." repeatedly | Fixed in 0.6.2 — CRLF files could never match. The error now shows the nearest real lines |
| Replies look like normal chat, no tools used | Usually the primer never sent. Update to 0.6.1+; if it persists, `/clear` and retry — the agent now also nudges itself when a task ends with no tool call |
| `serve`: "Refusing to listen on ... without an API key" | You set `--host` to a network address. Add `--api-key`, or keep the default `127.0.0.1` |
| API returns 403 "Origin ... is not allowed" | A browser app is calling it. Start with `--cors-origin <that app's URL>` |
| `Ctrl+V` does nothing | Your terminal keeps Ctrl+V for its own paste (usual on Windows Terminal and some Linux setups). Type `/paste` instead — same thing |

### Why there's no single-file binary

Tried it; it doesn't hold up. Playwright reads its own files at runtime — its
`package.json`, the browser registry, `launchApp` — so bundling it into one
executable fails with a different `MODULE_NOT_FOUND` each time you patch the last
one. A binary built that way would break in ways users couldn't diagnose, and again
on every Playwright upgrade.

The installer and the release tarball (`npm run package`, ~4 MB) are the honest
version of the same idea: one command, no build. They need Node on the machine,
which is a small ask next to Chrome, which is needed anyway.

The [desktop app's exe](#desktop-app) gets around this without bundling Playwright: it's
an archive that carries Node and real `node_modules`, and unpacks them when it starts.

## Versioning

Semantic versioning, reported by `gemini-code --version`.

| Version | Highlights |
| --- | --- |
| **0.11.0** | MCP servers over stdio, HTTP and SSE, loaded on demand, with project servers approved before they start |
| **0.10.0** | portable Mac app; a folder picker on each chat; Gemini told which OS, shell and tools it's working with; model picker fixed after Gemini's November 2026 menu change, and locked models recognised by their padlock |
| **0.9.0** | Claude-compatible skills, installed from GitHub with `gemini-code skills add` or the app's Skills page |
| **0.8.2** | desktop app and standalone Windows exe, on-demand tool loading with `tool_search`, 40 tools including plan mode, `ask_user`, notebooks, skills and git history, model picker read live from Gemini |
| **0.4.1** | Windows: commands run in the same console with output captured, Git Bash preferred over cmd, process trees killed properly |
| **0.4.0** | command output saved to searchable logs; errors surfaced from anywhere in a long build |
| **0.3.1** | stops the loop ending on a progress report; continuation nudging from the plan |
| **0.3.0** | `web_search`, verified interactive browsing (click / back / type+submit / JS buttons) |
| **0.2.1** | fixes confirmation prompts double-echoing and leaking answers into the task queue; cross-platform build fix |
| **0.2.0** | interactive browsing, image input, file-editing tools, parallel workers, orchestrator mode, plan journal, `/undo`, cross-platform installers |
| **0.1.0** | first working agent loop: prompted tool calls, read/write/bash, context and memory |

Because this drives a UI nobody versions for us, **patch releases are mostly
selector repairs**. If it suddenly stops sending or reading replies, update before
debugging.

## Use

Just run it:

```bash
cd ~/code/my-project
gemini-code
```

It starts Chrome itself if one isn't already running (a dedicated profile at
`~/.gemini-code/profile`, separate from your everyday browsing), attaches, and goes.

**The one manual step is signing in** — and only when you're actually signed out.
The profile keeps the session, so that's typically once, not once per run. When it
happens, the agent detects it, brings the Chrome window to the front, and waits
while you sign in, then carries on by itself. In a non-interactive shell it fails
immediately with instructions instead of blocking, since there's nobody there to
sign in.

Why signing in stays manual: Google deliberately blocks sign-in from
automation-driven browsers, and this project doesn't try to defeat that (see
[Why login is manual](#why-login-is-manual)). Nothing here ever touches your
credentials.

`gemini-code open-chrome` and `gemini-code login` still exist if you'd rather do
those steps explicitly.

Type a task. `/help` lists commands. `exit` quits.

### Commands

| Command | What it does |
| --- | --- |
| `/model` | show current model |
| `/model fastest\|fast\|pro` | switch model |
| `/thinking on\|off` | extended thinking |
| `/undo` | revert all file changes from the last task |
| `/plan`, `/plan clear` | show / delete the progress journal |
| `/memory`, `/remember <note>` | show / append durable project memory |
| `/clear` | start a fresh Gemini thread |
| `/gems` | list the Gems on your account |
| `/gem <name>`, `/gem off` | consult a Gem for project knowledge, or stop using one |
| `Ctrl+V` or `/paste` | attach an image from the clipboard (macOS, Windows, Linux) |
| `/image <path>` | attach an image file — or just drag one into the terminal |
| `/tools` | list tools available to Gemini |
| `/exit` | quit |

Typing **while a task runs** steers it — your text is folded into the next turn as a
`USER UPDATE`, so you can redirect mid-flight instead of waiting.

### Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_CODE_MODEL` | `fast` | `fastest` \| `fast` \| `pro` |
| `GEMINI_CODE_GEM` | unset | Gem to consult, by name or id (same as `--gem`) |
| `GEMINI_CODE_GEM_MODE` | `reference` | `inside` runs the whole session in the Gem |
| `GEMINI_CODE_ORCHESTRATOR` | `1` | `0` = one tab does everything |
| `GEMINI_CODE_MAX_WORKERS` | `3` | parallel worker tabs |
| `GEMINI_CODE_AUTO_APPROVE` | unset | `1` skips all y/N confirmations |
| `GEMINI_CODE_IDLE_NUDGES` | `1` | times to push back on a task that ends with no tool call |
| `GEMINI_CODE_MAX_TURNS` | `60` | tool-call turns one task may take |
| `GEMINI_CODE_STALL_TURNS` | `8` | failing turns before it's told to change approach |
| `GEMINI_CODE_REPEAT_FAILURES` | `3` | identical failures before the same |
| `GEMINI_CODE_PROFILE` | `~/.gemini-code/profile` | Chrome profile dir |
| `GEMINI_CODE_URL` | `https://gemini.google.com` | Gemini address, for companies that serve it from their own URL (e.g. `https://gemini.google.com.<proxy>`). A host or a full `/app` link works |
| `GEMINI_CODE_RESPONSE_TIMEOUT_MS` | `300000` | how long to wait for a reply |
| `GEMINI_CODE_TURN_RETRIES` | `2` | re-sends before a turn fails |
| `GEMINI_CODE_WORKER_RETRIES` | `1` | worker retries in a fresh tab |
| `GEMINI_CODE_MAX_REPORT_CHARS` | `2000` | cap on what a worker reports back |
| `GEMINI_CODE_REMINDER_TURNS` | `5` | how often the tool-call contract is restated |
| `GEMINI_CODE_DRIFT_NUDGES` | `2` | nudges when a reply abandons the protocol |
| `GEMINI_CODE_BASH_TIMEOUT_MS` | `60000` | foreground command timeout |
| `GEMINI_CODE_MCP_TIMEOUT_MS` | `60000` | how long one MCP tool call may take |
| `GEMINI_CODE_SHELL` | Git Bash on Windows, else `sh` | shell commands run in (e.g. `powershell.exe`) |
| `GEMINI_CODE_CLAUDE_SKILLS` | `1` | `0` = don't use skills from `~/.claude/skills` |

## Use it as an OpenAI-compatible API

`gemini-code serve` puts an OpenAI-style HTTP API in front of your signed-in Gemini
session, so any app, script or SDK that lets you set a base URL can use it — no code
changes beyond that:

```bash
gemini-code serve                 # http://127.0.0.1:8787/v1
```

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="anything")
r = client.chat.completions.create(
    model="gemini-web-flash",
    messages=[{"role": "user", "content": "Explain CORS in two sentences."}],
)
print(r.choices[0].message.content)
```

```ts
import OpenAI from "openai";
const client = new OpenAI({ baseURL: "http://127.0.0.1:8787/v1", apiKey: "anything" });
```

```bash
curl http://127.0.0.1:8787/v1/chat/completions -H "Content-Type: application/json" \
  -d '{"model":"gemini-web-flash","messages":[{"role":"user","content":"Hello"}]}'
```

**Claude Code** works too. It speaks Anthropic's Messages API, which the server also
serves at `/v1/messages`:

```bash
gemini-code serve
ANTHROPIC_BASE_URL=http://127.0.0.1:8787 ANTHROPIC_AUTH_TOKEN=anything claude
```

Tested with Claude Code 2.1 against a live session: it creates, runs and edits files
through its own tools, each turn continuing the same Gemini thread. Worth knowing:

- Claude Code's first request is ~110 KB (its system prompt plus a dozen tool schemas).
  Anything over `GEMINI_CODE_API_INLINE_CHARS` (20,000) goes to Gemini as an attached
  `request.md` instead of being typed into the box.
- `opus` maps to the top model, `haiku` to the lightest, everything else to the default.
  A model your plan doesn't include is noted once and skipped, not retried per request.
- Claude Code sends small side requests (titles, summaries) next to each turn. Those take
  a second tab so they don't wipe the main conversation; `--tabs` caps how many open, and
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` turns most of them off.
- Expect roughly 10-20 s per turn: slower than the real API.

**What's supported** (all tested with the official OpenAI Python SDK against a live
session):

| Feature | Notes |
| --- | --- |
| `GET /v1/models` | `gemini-web-flash` (default), `gemini-web-pro`, `gemini-web-flash-lite` |
| `POST /v1/chat/completions` | system, user, assistant and tool messages |
| `POST /v1/messages` | Anthropic Messages API (Claude Code): streaming, `tool_use` / `tool_result`, images |
| Streaming (`stream: true`) | server-sent events ending in `[DONE]`; `stream_options.include_usage` works |
| Function calling (`tools`) | returns real `tool_calls` with `finish_reason: "tool_calls"`; `tool_choice` `auto` / `required` / a named function / `none` |
| Images | `image_url` parts, as `data:` URLs or `http(s)` URLs |
| Markdown output | code fences with their language, headings, lists and tables, rebuilt from the rendered reply |

Model names are lenient: `gemini-2.5-pro` picks Pro, anything with `lite` picks
Flash-Lite, and names it doesn't know (a hard-coded `gpt-4o`, say) get the default
rather than an error.

**How a stateless API maps onto a stateful chat.** Every API request carries the whole
conversation; a Gemini tab remembers its own thread. When a request is exactly an
earlier one plus new turns — how chat clients and agent loops normally work — it
**continues that tab's thread** and sends only the new turn, which is faster and keeps
Gemini's own context. Anything else starts a fresh thread with the conversation folded
into one prompt.

**Concurrency.** Each request gets its own tab (`--tabs`, default 2, max 8); requests
beyond that wait in line. Tabs open on demand.

| Flag | Env | Default |
| --- | --- | --- |
| `--port` | `GEMINI_CODE_API_PORT` | `8787` |
| `--host` | `GEMINI_CODE_API_HOST` | `127.0.0.1` |
| `--tabs` | `GEMINI_CODE_API_TABS` | `2` |
| `--api-key` | `GEMINI_CODE_API_KEY` | none |
| `--cors-origin` (repeatable) | `GEMINI_CODE_API_CORS` (comma-separated) | none |

**Security** — this exposes your Gemini account, so the defaults are strict:

- It listens on **localhost only**. Binding to any other address is refused unless an
  API key is set, since otherwise anyone who could reach the port could use your account.
- With `--api-key`, every request needs `Authorization: Bearer <key>`.
- **Requests from web pages are refused** unless you allow that page's origin with
  `--cors-origin`. A site you happen to visit could otherwise send requests to
  localhost and use the account. Requests must also be `application/json`, which makes
  browsers ask permission (a preflight) first.

**Limits worth knowing:** `usage` token counts are estimates (the web UI reports none);
streaming arrives in bursts rather than token by token, because it's read off the page
as Gemini renders it; and latency is that of the web UI — a few seconds for a short
answer. It's your personal Gemini session, so keep it for your own tools rather than
putting it behind a public service.

## Desktop app

A native app (PySide6, no web server) with the chat and every setting in one window.

Download it from the [latest release](https://github.com/Muruganandham18/gemini-code/releases/latest).
Node.js and the agent are inside, so Google Chrome is all you need installed.

- **Windows:** `gemini-code.exe`. It's one file that unpacks itself to a temp folder when
  it starts. It isn't code-signed, so SmartScreen may warn you the first time: choose
  **More info**, then **Run anyway**.
- **Mac (Apple Silicon):** `gemini-code-macos-arm64.zip`. Unzip it and move
  `gemini-code.app` to Applications. It isn't signed by Apple, so the first time macOS says
  it can't be opened: open **System Settings → Privacy & Security** and choose **Open
  Anyway**, or run `xattr -dr com.apple.quarantine /Applications/gemini-code.app`. Intel
  Macs can use the [terminal install](#install) instead.

To run it from a checkout instead, which needs Node.js and Python 3.10+:

```powershell
powershell -ExecutionPolicy Bypass -File ui\setup.ps1
```

Then double-click `ui\gemini-code-ui.bat`. On macOS or Linux, `npm install && npm run
build`, make a venv, `pip install -r ui/requirements.txt`, and from `ui/` run
`python -m gemini_code_ui`. `ui\build_exe.ps1` builds the exe yourself, and `ui/build_mac.sh`
the Mac app.

Choose a project folder and the agent starts there. The first time, Chrome opens for
you to sign in by hand; the app carries on by itself once you have.

| Page | What's there |
| --- | --- |
| **Chat** | Tasks and questions, live tool activity, rendered answers, and Allow/Deny for each write, command and network request. Typing during a task steers it, and **Stop** ends it before the next turn. Attach images with the button, by pasting, or by dropping them on the composer. The terminal's slash commands work; `/help` lists them. |
| **Plan** | `GEMINI-PLAN.md`, the journal of the current task |
| **Memory** | `GEMINI.md`, the durable project memory |
| **Skills** | Your skills, and installing more from GitHub |
| **MCP servers** | How each server is doing, and an editor for the project's `.mcp.json` |
| **Settings** | Every `GEMINI_CODE_*` variable in [Environment](#environment), with the same defaults. Model and thinking live in the composer's picker instead |
| **API server** | Start and stop `gemini-code serve`, with its address, port, tabs, key and CORS origins |
| **Logs** | Everything the agent reported |

The picker in the composer lists exactly what Gemini's own picker offers your account,
read from the browser each time it opens, so it follows new models and plan changes by
itself. Models above your plan show **Upgrade** and can't be chosen: Gemini answers those
with a paid upgrade dialog, so the agent refuses them without clicking.

Model, thinking and Gem changes apply at once. Saving **Settings** restarts the agent,
because it reads most of them only at startup, and that starts a new Gemini thread.

**Stop** can't interrupt Gemini mid-reply, or worker tabs that are already running: it
takes effect at the next turn of the main tab. **Restart agent** is the hard stop.

Settings are kept in `~/.gemini-code/ui-settings.json`, including the API key if you set
one, unencrypted.

The app runs the agent as a child process and talks to it over `gemini-code bridge`:
one JSON object per line on stdin and stdout, documented in
[`src/bridge/bridge.ts`](src/bridge/bridge.ts). Anything else could drive it the same way.

```bash
python ui/tests/test_app.py        # the app against a fake agent, no browser
python ui/tests/real_bridge.py     # the real agent over its pipes
```

## Tools

Gemini is told which system it's working on: Windows, macOS or Linux, which shell its
commands run in (Git Bash, cmd or PowerShell on Windows), whether the tools are BSD or GNU,
and which of `python`/`python3`, `node` and `git` are actually installed. Windows Python is
found by running it, since a Store install is invisible to a file check and Windows ships a
fake `python.exe` that only opens the Store.

Gemini sees a small core set in full. The rest are named and nothing more, and it loads
what it needs with `tool_search`, so the first message stays small and context goes on
the work.

| Claude Code | Here | Loaded |
| --- | --- | --- |
| Read | `read_file`, and `read_files` for several at once | core, on demand |
| Write | `write_file` | core |
| Edit, MultiEdit | `edit_file`, `multi_edit` | core, on demand |
| Glob | `find_files` | core |
| Grep | `search_code` | core |
| Bash | `run_bash` | core |
| BashOutput, KillShell | `check_output`, `kill_process` | core, on demand |
| Monitor | `wait_for_output` | on demand |
| LS | `list_files`, `file_info` | core, on demand |
| NotebookRead, NotebookEdit | `notebook_read`, `notebook_edit` | on demand |
| WebFetch, WebSearch | `fetch_url`, `web_search` | on demand |
| Browser tools | `read_page`, `screenshot_page`, `browser_open`, `browser_do`, `browser_close` | on demand |
| Task | `delegate_tasks` | core |
| TodoWrite | `update_plan` | core |
| AskUserQuestion | `ask_user` | on demand |
| EnterPlanMode, ExitPlanMode | `enter_plan_mode`, `exit_plan_mode` | on demand |
| Skill | `use_skill`, see [Skills](#skills) | core |
| ToolSearch | `tool_search` | core |
| LSP | `code_outline`, `find_symbol`: pattern-based, not a language server | on demand |
| git through Bash | `git_status`, `git_diff`, and read-only `git_log`, `git_show`, `git_blame` | core, on demand |
| File operations through Bash | `move_file`, `copy_file`, `delete_file`, all undoable with `/undo` | on demand |

**Loading.** `tool_search` takes keywords, or `select:a,b` to load several in one call,
which matters because each tool call is a whole Gemini message. Calling a tool that was
never loaded runs nothing and returns its definition, so a guess at its arguments costs a
turn rather than doing the wrong thing. Worker tabs load their own.

**Plan mode.** Only tools on an explicit read-only list run, so a new tool is blocked
until someone decides it's safe. Gemini can enter it with `enter_plan_mode`, or you can
with the **Plan mode** button in the app. It ends when you approve a plan through
`exit_plan_mode`.

Not here: git worktrees, and scheduled or cloud agents.

## MCP servers

Tools from other programs arrive as `mcp__<server>__<tool>`, loaded on demand like the
rest, so a server with fifty tools costs fifty names rather than fifty schemas. List them
in `.mcp.json` in the project, in the same format as Claude Code, or in
`~/.gemini-code/mcp.json` for every project. The desktop app's **MCP servers** page shows
how each is doing and edits the project's file.

```json
{
  "mcpServers": {
    "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] },
    "tracker": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${TRACKER_TOKEN}" } }
  }
}
```

A project's config can name any command, so opening a repository never runs one:

- Each server in a project's `.mcp.json` needs your approval before it starts, **even with
  auto-approve on**. It's remembered until its config changes.
- Each tool call asks first, like any other side effect.
- Plan mode blocks all MCP tools, whatever a server says about them.
- A server gets a minimal environment, not your shell's secrets. `${VAR}` in the config
  passes one on deliberately.

Servers run over stdio, Streamable HTTP, or SSE (`"type": "sse"`). OAuth sign-in isn't
supported, so an HTTP server needs a token in `headers`. In the exe and Mac app, a server
started with `node` uses the bundled Node, so it works without Node installed; one started
with `npx` or `python` still needs that installed. `/mcp` lists servers in the terminal.

## Skills

Skills use the same format as Claude Code: a folder with a `SKILL.md`, plus whatever scripts
and references it bundles. Install them from any public GitHub repository:

```bash
gemini-code skills add anthropics/skills --only=pdf,docx
gemini-code skills add https://github.com/owner/repo/tree/main/skills/my-skill
gemini-code skills list
gemini-code skills remove pdf
```

In the desktop app, the **Skills** page does the same: paste a repository, tick what you
want, and install. A repository with several skills asks which you want, and `--all` takes
them all. Installed skills go in `~/.gemini-code/skills`.

Skills are also picked up from `.gemini-code/skills` and `.claude/skills` in the project and
from `~/.claude/skills`, so what you already have for Claude Code works here. Gemini sees
each skill's name and description at the start of a thread and loads the rest with
`use_skill` when one fits, including its bundled files. `${CLAUDE_SKILL_DIR}`, `{baseDir}`
and `$ARGUMENTS` work, and Claude Code's tool names are translated to the ones here.

Worth knowing:

- **A skill is instructions the agent follows, so only install ones you trust.** Installing
  shows how many scripts a skill bundles. Running one still asks first, like any command.
- **Only you can install a skill.** No tool does it, so a page Gemini reads can't add one.
- **Names and descriptions go to Gemini**, including those in `~/.claude/skills`. Turn that
  folder off with `GEMINI_CODE_CLAUDE_SKILLS=0`, or in Settings.
- **Some skills can't work here.** One that depends on a Claude-only feature, or on a tool
  that doesn't exist here, will run into that when followed.
- New skills join Gemini's list at the next new chat.

## How it works

### Tool use without function-calling

The web UI has no function-calling API, so tool use is prompted: Gemini is told to
emit a JSON code block, and this program parses it, runs the tool locally, and sends
the result back as the next message in the same thread. Gemini's own UI keeps the
conversation history — this tool never replays it.

One subtlety worth knowing: the UI renders markdown to HTML before we can read it,
so a ` ``` ` fence never survives as literal backticks — only the *content* of the
rendered code block does. Tool-call detection therefore looks for `{name, args}`
JSON inside rendered code blocks, not for fence characters.

### Master / worker

By default the main tab is an **orchestrator**, not a coder. It plans
(`update_plan`), delegates implementation to parallel worker tabs
(`delegate_tasks`), then **validates** the result — reading a key file, running the
build — and delegates a correction round if something's wrong.

This exists to protect the main thread's context. The web UI gives no
context-window control and silently truncates long threads, so if the main tab
writes the code itself its thread fills with file contents and it loses the plot on
the actual product. Workers return **short reports**, hard-truncated on the way back
so a worker that ignores its brief still can't flood the orchestrator. Workers can't
delegate further, so it can't nest.

Set `GEMINI_CODE_ORCHESTRATOR=0` for small one-off tasks where delegation is just
overhead.

### Images and screenshots

Gemini can see things, two ways:

- **You give it an image** — press **Ctrl+V** (not Cmd+V) to attach whatever
  screenshot is on your clipboard; `/paste` does the same, `/image <path>` takes a
  file, and dragging a file into the terminal works too.

  It has to be **Ctrl+V**: macOS terminals handle Cmd+V themselves and deliver only
  clipboard *text* to the process, so an image paste arrives as nothing at all and
  there's no keystroke to hook. Ctrl+V does reach the program, so that's the
  binding — same reason Claude Code uses it.

  If your terminal claims Ctrl+V for its own paste (Windows Terminal does, and so do
  some Linux setups), `/paste` does exactly the same thing.
- **It searches** — `web_search` returns titles, URLs and snippets (DuckDuckGo's
  HTML endpoint: no API key, and not Google, which blocks automated requests).
  For a package's current version, fetching the registry directly is more
  reliable, and the tool description says so.
- **It browses interactively** — `browser_open` opens a live tab and returns the
  page text *plus a numbered list of its buttons, links and inputs*;
  `browser_do` clicks them, types into them, submits, scrolls, goes back or
  screenshots. The page stays open between calls, so it can click → look → type →
  click again, the way a person does. Refs are numbered rather than CSS selectors
  because asking a model to invent `div.css-1x7f2 > button:nth-child(3)` from a
  text dump is guesswork that silently clicks the wrong thing.

  Approval is **per origin**: this tab shares the browser's signed-in session, so
  approving `example.com` must not silently authorise a hop to `mail.google.com`.
  Each new origin is confirmed on arrival, and an action that navigates somewhere
  unapproved is reversed.
- **It takes its own** — the `screenshot_page` tool opens a URL in a throwaway tab
  of the same browser, captures it (optionally `fullPage`, or one `selector`), and
  attaches the image to its next message. It works against localhost dev servers,
  so the agent can look at the page it just built instead of reasoning about the
  HTML blind. Confirmed per-URL, because the page loads with your session cookies.

Files you supply are never deleted after sending; only images the agent generated
in its own temp directory are cleaned up.

### Protocol drift in long threads

Prompted tool-calling degrades as a thread grows: the primer falls out of a context
the web UI truncates without telling anyone, and Gemini reverts to chatting —
"Sure, I'll create that file:" followed by the contents in a code block, with no
tool call. To a parser that's indistinguishable from a finished answer, so the task
would end having done nothing, which looks like the app ignoring the reply.

A second failure looks similar but isn't drift: the model follows the protocol
correctly and simply **stops early**, answering with a progress report — *"the
migration is underway…"* — which has no tool call, so the loop treats it as
finished and the work ends half-done. Two signals catch it: **plan steps it
recorded but never ticked off** (the strongest evidence), and language describing
work still in flight. Either pushes it to carry on
(`GEMINI_CODE_CONTINUE_NUDGES`, default 3). Completion wording still ends the
task normally.

For drift proper, the tool-call contract is **restated every few turns**
(`GEMINI_CODE_REMINDER_TURNS`), and a reply that pasted code while *announcing* an
action gets **nudged back** to the protocol (`GEMINI_CODE_DRIFT_NUDGES`, default 2)
rather than accepted. The nudges are capped so a genuine answer that happens to
quote code can't cause a loop.

If a session has gone very long and quality is dropping, `/clear` starts a fresh
thread — the plan journal carries the work forward.

### Long-running commands

`npm run dev` and friends never exit, so running one in the foreground would block
the agent until a timeout, then kill the server anyway. Those are detected and
**started in the background** instead, returning a handle immediately:

```
⏺ run_bash(npm run dev)
  ⎿ Started in the background as "bg_mu1kcjgg"
⏺ check_output(id: bg_mu1kcjgg)
⏺ kill_process(id: bg_mu1kcjgg)
  ⎿ Stopped "bg_mu1kcjgg" and its children.
```

**Every command's output is saved to a log**, foreground ones included, and the
result reports its id. That matters for builds: a failing `npm run build` can emit
thousands of lines with the error in the *middle*, so returning a tail throws away
the part that explains the failure. On a non-zero exit the error lines are pulled
out and shown wherever they appear:

```
Exit code 1
Error lines found in the output:
  line 1501: ERROR in src/components/Customer.vue:42  Cannot find name 'defineProps'

[3003 lines total, saved as "fg_mu2y6diu" — search it with
 check_output {"id": "fg_mu2y6diu", "grep": "error"} rather than re-running]
```

`check_output` then greps that log with surrounding context, so the agent finds
the cause without paging through the whole thing or re-running the build.

Set `background: true` explicitly for anything else that doesn't return.
Everything is spawned in its own **process group**, so killing takes the whole tree
down — otherwise `npm run dev` orphans the node server, which keeps holding its
port after the agent is gone. Anything still running is stopped when the CLI exits.

### Working in real code

The composer budget is the binding constraint, so the file tools are built to move
as little text through the thread as possible:

- **`edit_file`** replaces an exact piece of text, leaving the rest alone. Changing
  a constant in a 600-line file costs a few hundred bytes instead of regenerating
  6 KB — and regeneration silently loses anything the model doesn't reproduce
  exactly. An ambiguous match is **refused**, never guessed, so it can't quietly
  edit the wrong line.
- **`search_code`** finds things by regex (`file:line`) without reading files.
- **`read_file`** takes `offset`/`limit` and windows large files rather than
  dumping them. It returns text **verbatim, without line numbers** — deliberately,
  because the model copies from it straight into `edit_file`, and a `42 ` prefix
  would make every edit fail to match.
- **`git_status` / `git_diff`** let it review what it actually changed before
  calling a task done. Read-only, so no confirmation.
- **`/undo`** reverts every file change from the last task — restoring what was
  overwritten and deleting what was created. Snapshots are taken before each
  write, grouped per task, which matters most with `GEMINI_CODE_AUTO_APPROVE=1`
  where nobody is eyeballing each edit. Repeated edits to one file in a task
  still restore the *pre-task* version, not an intermediate one.

A real run against a 600-line file: `search_code` → `read_file` (9 lines) →
`edit_file` (1 replacement), with all 199 functions intact.

### Context

- **Project tree** — built at startup so Gemini knows the layout without spending
  tool calls on `ls`.
- **Project docs** — every `.md` in the project (README, `docs/`) as initial
  knowledge about intent and conventions.
- **`GEMINI.md`** — durable memory replayed every session; Gemini appends to it via
  the `remember` tool.
- The tool-call rules always go **inline** (Gemini can't emit a valid call without
  them). Bulky knowledge is **uploaded as a file** when it outgrows the composer, as
  is any tool output over ~4,000 chars.

### Crash-resumable plan journal

Every task writes `GEMINI-PLAN.md` as it goes — the task, the model's checklist, and
a timestamped log of every tool call, flushed after each step:

```md
- **Status:** in_progress
## Plan
- [x] Create src/add.py
- [ ] Create src/sub.py
## Progress
- 15:40:01 write_file(src/add.py) -> ok
```

Because it's written during the work rather than at the end, a file left
`in_progress` (or `interrupted`, which Ctrl+C sets) is itself the signal that work
was cut short. The next run detects it and continues from the first incomplete step
instead of starting over.

### Why login is manual

Google's sign-in flow detects browsers driven over the DevTools protocol — which is
what Playwright always is, on any Chrome binary — and refuses to complete login on
them. That's an intentional anti-automation control, and this project does not try
to defeat it.

Instead `open-chrome` launches an ordinary Chrome window that you sign into by hand,
and the agent **attaches** to it afterwards over CDP. Verified: `navigator.webdriver`
is `false` on the attached page, because nothing automated it at launch time. Only
the security-sensitive step stays human.

### Tab marking

Worker tabs get a pinned title (`🤖 gemini-code · <name>`), a distinct favicon, and a
`beforeunload` guard so Chrome asks before you close one mid-task. Chrome tab
*groups* would be ideal but are only reachable from the `chrome.tabGroups`
**extension** API — the DevTools Protocol exposes nothing for them.

## Safety model

`write_file`, `run_bash`, `fetch_url` and `screenshot_page` each require a y/N confirmation showing
exactly what will happen (`fetch_url` shows the full URL, since a request can carry
local data off the machine). Prompts are serialized so parallel workers can't
interleave them. File tools refuse paths outside the project root.
`GEMINI_CODE_AUTO_APPROVE=1` disables all of this — don't, until you trust it.

Your Chrome profile (`~/.gemini-code/profile`) holds a live Google session. Treat it
like a password: never commit it, never copy it around. It's gitignored here.

## Development

```bash
npm test             # 56 tests: parser, tools, loop, workers, plan, context
npm run test:browser # headless Chromium: launch, logged-out detection, interactive browsing
npm run test:e2e     # REAL Gemini round trip (needs open-chrome + sign-in)
npm run dev          # run from source without building
```

```
src/
  driver/     Playwright automation (selectors.ts is the DOM-coupled file)
  agent/      prompt contract, tool-call parsing, the agent loop, worker pool
  tools/      read/write/bash/fetch/list/remember/update_plan
  context/    project tree, docs, GEMINI.md memory, plan journal
  ui/         terminal formatting
  bridge/     the agent as JSON lines over stdio, for the desktop app
  cli.ts      REPL, slash commands, orchestrator wiring
ui/           the desktop app (Python, PySide6)
```

The non-obvious failures found while building this — the ones that cost real
debugging time, several of them traps anyone automating a chat web UI will hit — are
written up in [`docs/engineering-notes.md`](docs/engineering-notes.md).

## Licence

MIT

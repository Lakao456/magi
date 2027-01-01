# Agent Office

A desk for AI employees. Every AI session is an **employee** with its own chat. Employees sit in a company: an
orchestrator, a manager per project, and workers under them. A manager instructs its reports, reports answer upwards,
and you can talk to any of them directly. Claude and Codex employees work on the same files and message each other in
any direction.

It drives the official **Claude Code** and **Codex** command-line programs on your own subscriptions. It never touches
their login files and never calls a model API itself.

**Status: the engine and a first desktop window.** The engine is used from a terminal or from the window (Electron,
dark, built and tried on a Mac). Everything below works today and is covered by tests. Not there yet: hiring from the
window, a packaged app you can double-click, Windows.

## What you need

- Node 24 or newer (the engine is TypeScript run directly by Node; there is no build step and no runtime dependency)
- For the window: `npm install`, which fetches Electron (a development dependency; the engine itself still needs nothing)
- `claude` and `codex` installed and signed in by you, in your own terminal

## Try it

`bin/office` is the command. Put `bin` on your PATH or make an alias to it.

```sh
npm install                      # the type checker and Electron for the window
npm test                         # 56 tests with stand-in employees: no model calls, no cost
bin/office selftest              # one small real call to each program

bin/office project add Demo /absolute/path/to/a/folder --share /absolute/path/to/shared/notes
bin/office hire Demo lead   --vendor claude --tier manager
bin/office hire Demo writer --vendor claude --as writer --model haiku      # joins under the manager
bin/office hire Demo critic --vendor codex  --as critic
bin/office talk lead             # a live chat: type, read the answer, answer yes or no when asked
```

`bin/office` with no arguments lists every command. `office send` and `office run` do the same as `talk` without the
live prompt. Data lives in `~/AgentOffice` (set `AGENT_OFFICE_HOME` to move it; keep it on a local disk that is not synced).

`npm run test:live` runs the real programs through a three-level job, the folder rules, memory across turns, pictures by
path and a cut-and-resume, inside a throw-away folder (about twenty short turns of plan). `npm run test:carry` makes a
throw-away Claude Code conversation, carries it over and checks everything in the next two sections (about six).

## The window

```sh
bin/office window                # or: npm run app
```

One window on the whole company, on the same data folder as the terminal:

- **Left:** how many are working, waiting for you or blocked, today's plan use per vendor, every project with its
  people, the archive, and a small map of the team.
- **Middle:** one tab per chat. A chat shows who instructed whom, each answer, what every turn cost, the steps of a
  running turn as they happen, and the cards that need you: a permission request, a held message, a review. The message
  box takes files, and sets the model and the effort for that employee.
- **Right:** what the employee has shown you (pictures, clips, snippets, links, pages), or its numbers for today.
- **Also:** "Waiting for you" (everything that needs an answer, across all teams), the team graph, the archive with
  "Read the chat" and "Restore", STOP all, and a sign-in check.

The window holds the office while it is open, so `office talk` and `office run` in a terminal wait until it is closed
(and the window says so if a terminal got there first). Read-only commands such as `office status` work either way.

What the window is built not to do:

- **No network and no web content.** The page is loaded from the program's own folder under a strict content policy,
  every other request is cancelled, and the page cannot open a window or navigate. It talks to the engine through one
  short list of named requests; the engine runs in its own Node process, connected by a private channel, with no port.
- **Everything an employee wrote is shown as plain text.** Nothing from a chat is ever treated as page markup, and the
  same screen-safe cleaning the terminal uses is applied before anything reaches the page.
- **A yes cannot be clicked by accident or by surprise.** A permission card shows the whole request. "Allow" stays off
  for two seconds after the card appears and, for a long request, until you have scrolled to its end; the engine checks
  both again. Each button is tied to one request, and there is no keyboard shortcut for yes.
- **It changes very little.** From the window you can send, answer, stop, pause, resume, archive, restore, and set an
  employee's model and effort. Permissions, folders and hiring stay in the terminal.
- **Files are opened by the office, not by the page.** The page names an item by its id, never by a path. Only pictures
  and clips are displayed; documents of safe kinds can be opened, and anything that could run is only shown in its
  folder. A file is judged by where its name really leads, so a link named like a picture that points at a program is
  neither displayed nor opened. "Open" hands the other app a read-only copy kept in the window's own folder (up to
  1 GB), so nothing can be swapped in under the name between the check and the opening. To work on the file itself,
  use "Show in folder".

`npm run test:window` builds a made-up office in a temp folder, walks a hidden window through every screen with a
stand-in for the claude program, checks the rules above that can be checked, and saves a picture of each screen
(give it a folder name to keep them). No model call, and the real office is not touched.

## The company

| Tier | How many | Reports to | How long it stays |
|---|---|---|---|
| Orchestrator | one | you | for the life of the company; it cannot be let go |
| Project manager | one per project | the orchestrator | until you conclude the project |
| Worker | any number | its project's manager, or another worker | comes and goes |

- `office archive <who>` lets a worker go. Its whole chat moves to the **archive**, its reports move up one level, mail
  it never read is dropped. `office hire ... --replaces <name>` does that and seats a new employee at the same desk.
- `office archive` is the archive page: everyone who left, with their last words, and the projects that concluded.
  `office chat <id>` reads an archived chat; `office restore <id>` brings the employee back with the conversation it had.
- `office conclude <project>` ends a project: its manager and staff go to the archive. Restoring the manager reopens it.

## Carrying a chat over from Claude Code

```sh
bin/office sessions                       # your Claude Code conversations, newest first
bin/office import 1a2b3c4d Demo builder   # by the first characters of the id
bin/office talk builder
```

The employee continues as a **copy** of that conversation (`--resume <id> --fork-session`), taken the first time you
write to it in the office. The original stays as it is and can stay open where it was. The copy works in the folder the
conversation ran in, with your whole Claude Code setup (settings, hooks, tool servers, skills), so it can do what it
could do before. Its first turn reloads the whole conversation, so that turn is the slow and costly one.

## Asking you first

An employee with the `edit_run` permission and your own setup (every carried-over chat) edits files in its own folders
freely. Any other step that needs permission (a command, another tool, a file elsewhere) stops and waits for you:

```
22:09:30  NEEDS YOUR YES OR NO
  [apr_1f3a9c2e] dev asks for this:
      tool: Bash
      command: npm test
      description: Run the tests
  y = yes   n = no   a = yes, and always allow this tool        (this answers apr_1f3a9c2e)
you -> dev  (y / n / a answers apr_1f3a9c2e)>
```

What you say yes to is what runs, so the request is shown whole: the tool and every field it would be given, each on
its own line, field names in full. A value that runs over several lines continues on lines that start with `|`, and characters that could
move the cursor or hide text are written out (as `\u001b` and the like). Nothing is shortened silently:

- A request longer than a screenful (6,000 characters) is cut with a line that says how much is missing. `y` and `a`
  are off for it until you have read all of it with `/show` (or `office show <id>`, then `office allow <id> --read`).
- A request too large to read at all (200,000 characters) never reaches you: it is refused, and the employee is told
  to work in smaller steps.
- Only one request is up at a time, and its id is in the prompt. `y`, `n` and `a` answer that one and no other. An
  answer typed within two seconds of a request appearing is not taken, so a key pressed for one request cannot land
  on the next. Further requests wait, and each is shown in full when its turn comes. `/allow <id>` and `/deny <id>`
  answer a request by its id.

From another terminal: `office guards` lists what waits, `office allow <id>`, `office deny <id> "why"`. No answer in ten
minutes counts as no. "Always" remembers a whole tool by name; commands and file writes are asked about every time,
because what they do depends on what they are given. The question travels over a local socket that the office owns,
and the answer goes back on the same connection, so nothing an employee can write to disk can pass for your yes.

Other employees never ask: a lean employee has no command tools at all, and one with plain `edit` is simply refused.

## How it works

```
you ──► mail ──► guards ──► queue ──► one turn per employee at a time ──► Claude Code / Codex (one process per turn)
                                            │
             final answer goes to whoever asked ◄── the employee's tool calls are checked again and posted
```

- **One process per turn.** A turn starts the vendor program with the waiting mail, and resumes the employee's own
  conversation by id. Nothing runs between turns, so an idle office costs nothing.
- **Mail, not shared memory.** Employees share folders. What one knows, another learns from a message or a file.
- **The final answer is routed for you.** It goes to whoever sent the instruction or question. For anyone else, the
  employee uses the office tool (`send_message`, `show_item`, `request_review`), a tiny MCP server that is the same for
  every vendor and only appends to a file. The engine checks every line again before delivering.
- **Who may message whom:** your manager, your reports, your peers under the same manager, and any direct line you
  grant. Project managers are each other's peers; the orchestrator's reports are the project managers.
- **Lean by default.** A Claude employee starts with about 7,000 tokens of context instead of the 60,000 a full
  personal setup can load: no plugins, no skills list, file tools only, confined to the project folder and the shared
  folders. Shared folders are read-only unless you allow an employee to edit them.
- **Mail is quoted.** Each message body reaches the reader between two marker lines that change every turn. Only the
  office's line above a body says who sent it, so a message cannot pass itself off as you or as the office.
- **The office's own files are fenced off.** No employee's file tools may change the database, the settings, or another
  employee's turn folder. The same goes for the office's own program, its whole folder: the engine, the window, the
  command and the packages they load. Whoever can change any of it can change what "asking you" means. The one way in
  is yours: `office set <who> --office-code on` lets a single employee work on the program, and `off` takes it back. A
  project folder, shared folder or working folder that holds the data folder is refused; one that holds the program,
  or sits anywhere inside its folder, is refused for everyone but such an employee. Folders are compared as the disk sees them, so a link or another letter case of
  the same folder is still that folder. All of it is checked again before every turn, and a folder that has since
  been swapped for a link to somewhere else is not used: the employee is not started, and you are told.
- **Read-only means read-only.** Someone with your whole setup and the `read_only` permission gets the three reading
  tools and nothing else; editing and command tools are refused by name, which outranks any "always allow" rule in
  your own settings.
- **Nothing an employee writes can redraw your terminal.** Everything the command prints has control codes and
  invisible characters taken out (by Unicode category, not from a list): text-direction marks, zero-width and tag
  characters, and the rest of what is drawn as nothing. In a permission request they are written out instead.

## What stops a runaway

| Guard | What it catches | What happens |
|---|---|---|
| Round cap | Two employees going back and forth on one task (3 rounds) | The next message is held; you allow two more rounds or end it |
| Chain limit | One task passed along too many times (8) | Held; you allow or end |
| Burst | More than 12 messages between two employees in 10 minutes | Held |
| Duplicate | The same message twice | Delivered once |
| Daily limits | Turns per employee, per project, per vendor | Mail waits until tomorrow, or you allow 10 more |
| Failures | Two failed tries per message; three failed turns in a row | You are asked; the employee is paused |
| Plan limit / signed out | The vendor says so | That vendor pauses; its mail waits; the other vendor keeps working |
| Stop | `office stop`, or a file called `STOP` in the data folder | Running turns are cut; mail stays queued |
| Crash | The office closed mid-turn | On the next start the turn is marked interrupted and its mail is back in the queue. Nothing re-runs by itself |

## Layout

```
bin/office                  the command
engine/src/engine.ts        the office: queue, routing, guards, tiers, the archive, permission requests, recovery
engine/src/store.ts         SQLite (node:sqlite) plus an append-only journal of every message
engine/src/handbook.ts      the two texts every employee gets: the handbook and the wake-up
engine/src/importer.ts      finding Claude Code conversations and carrying them over
engine/src/adapters/        one file per vendor, all on the same contract (claude, codex, and a fake for tests)
engine/office-tool/         the shared tool server (plain Node, no dependencies)
engine/src/cli.ts           the terminal front end
engine/src/host.ts          what the window may ask the office, and what it is told back
app/main.cjs                the window's own process: the page's guard, files, menus (Electron)
app/files.cjs               reading and opening a file an employee has shown, without trusting its name twice
app/preload.cjs             the three functions the page is given
app/renderer/               the page: plain modules, no framework, no build step
app/test/shots.ts           the walk-through test with pictures
engine/test/                stand-in tests; engine/test/live/ for the real programs
```

Adding a vendor means writing one adapter file.

## Your own settings

`~/AgentOffice/config.json` overrides the defaults in `engine/src/config.ts`. Useful keys:

```json
{
  "maxConcurrent": { "claude": 2, "codex": 2 },
  "vendorDailyCalls": { "claude": 300, "codex": 300 },
  "approvalWaitMs": 600000,
  "extraRules": ["A rule of your own that every employee must follow."],
  "claudeSettings": { "hooks": { "PreToolUse": [] } }
}
```

`claudeSettings` is handed to every Claude session, lean or with your own setup, so a guard hook you put here is never
left out. Employees with your own setup also get the hooks in your own Claude Code settings.

## Notes for Windows

Nothing in the engine is Mac-only: paths come from `node:path`, stopping a turn uses `taskkill /T` there, permission
requests use a named pipe instead of a socket file, and the tool server is started with the same Node that runs the
engine. Not yet tested on Windows.

## Limits to know about

- Only Claude Code conversations can be carried over. Codex and chat-app conversations cannot.
- Only Claude employees with your own setup can ask before a step. Lean employees have no command tools; Codex runs
  commands inside its own sandbox and has no way to ask.
- A carried-over chat loads your whole Claude Code setup on every turn (about 60,000 tokens, cached after the first).
- Codex can read any file the user can; its sandbox only limits writing. House rules tell it where not to look.
- The Codex command line is an alpha that updates by itself, so the self-test runs a real call and checks the shape of
  the answer.
- Employees cannot hire. Every hire is yours, and for now it is made in the terminal.
- The window and a terminal chat cannot both run turns at once: whichever opened the office first holds it.

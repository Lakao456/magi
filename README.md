# Agent Office

A desk for AI employees. Every AI session is an **employee** with its own chat. Employees sit in a hierarchy: a manager
instructs its reports, reports answer upwards, and you can talk to any of them directly. Claude and Codex employees work
on the same files and message each other in any direction.

It drives the official **Claude Code** and **Codex** command-line programs on your own subscriptions. It never touches
their login files and never calls a model API itself.

**Status: phase 1, the engine.** No window yet. Everything below works from a terminal and is covered by tests.
Next is the desktop window (Electron, dark, Mac first, Windows after).

## What you need

- Node 24 or newer (the engine is TypeScript run directly by Node; there is no build step and no runtime dependency)
- `claude` and `codex` installed and signed in by you, in your own terminal

## Try it

```sh
npm install                      # only the type checker, for development
npm test                         # 30 tests with stand-in employees: no model calls, no cost
npm run office -- selftest       # one small real call to each program

npm run office -- project add Demo /absolute/path/to/a/folder --share /absolute/path/to/shared/notes
npm run office -- hire Demo lead   --vendor claude --as lead
npm run office -- hire Demo writer --vendor claude --as writer --manager lead --model haiku
npm run office -- hire Demo critic --vendor codex  --as critic --manager lead
npm run office -- send Demo/lead "Have writer draft a one-page plan in plan.md, have critic review it, then tell me the verdict."
npm run office -- run            # runs turns until everything is quiet
npm run office -- chat Demo/lead
npm run office -- status
```

`npm run office` with no arguments lists every command. Data lives in `~/AgentOffice` (set `AGENT_OFFICE_HOME` to move
it; keep it on a local disk that is not synced).

`npm run test:live` runs the real programs through a three-level job, the folder rules, memory across turns, pictures by
path and a cut-and-resume, inside a throw-away folder. It uses about twenty short turns of plan.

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
- **Who may message whom:** your manager, your reports, your peers under the same manager, and any direct line you grant.
- **Lean by default.** A Claude employee starts with about 7,000 tokens of context instead of the 60,000 a full
  personal setup can load: no plugins, no skills list, file tools only, confined to the project folder and the shared
  folders. Shared folders are read-only unless you allow an employee to edit them.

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
engine/src/engine.ts        the office: queue, routing, guards, recovery
engine/src/store.ts         SQLite (node:sqlite) plus an append-only journal of every message
engine/src/handbook.ts      the two texts every employee gets: the handbook and the wake-up
engine/src/adapters/        one file per vendor, all on the same contract (claude, codex, and a fake for tests)
engine/office-tool/         the shared tool server (plain Node, no dependencies)
engine/src/cli.ts           the terminal front end
engine/test/                stand-in tests; engine/test/live/ for the real programs
```

Adding a vendor means writing one adapter file.

## Your own settings

`~/AgentOffice/config.json` overrides the defaults in `engine/src/config.ts`. Useful keys:

```json
{
  "maxConcurrent": { "claude": 2, "codex": 2 },
  "vendorDailyCalls": { "claude": 300, "codex": 300 },
  "extraRules": ["A rule of your own that every employee must follow."],
  "claudeSettings": { "hooks": { "PreToolUse": [] } }
}
```

`claudeSettings` is handed to every lean Claude session, so a guard hook of yours keeps working inside the confined profile.

## Notes for Windows

Nothing in the engine is Mac-only: paths come from `node:path`, stopping a turn uses `taskkill /T` there, and the tool
server is started with the same Node that runs the engine. Not yet tested on Windows.

## Limits to know about

- Commands (shell) are off for employees until the window has an approval screen.
- Codex can read any file the user can; its sandbox only limits writing. House rules tell it where not to look.
- The Codex command line is an alpha that updates by itself, so the self-test runs a real call and checks the shape of
  the answer.
- Employees cannot hire. Every hire is yours.

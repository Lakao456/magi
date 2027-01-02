# Magi

A company of AI employees on your own Claude Code and Codex. Every AI session is an **employee** with its own chat.
Employees sit in a company: a manager per project, workers under them, and, if you want one, an orchestrator above the
managers. A manager instructs its reports, reports answer upwards, and you can talk to any of them directly. Claude and
Codex employees work on the same files and message each other in any direction.

![The Magi window: the team on the left, one employee's chat in the middle, what it has shown on the right](docs/window.png)

It drives the official **Claude Code** and **Codex** command-line programs on your own subscriptions. It never touches
their login files and never calls a model API itself.

**Status: the engine, a desktop window and a Mac app**, built and tried on an Apple-silicon Mac. Everything below works
today and is covered by tests. Not there yet: Windows, and a ready-made download (you build the Mac app from this
folder with one command, and it is signed for the Mac it was built on).

The name is a nod to the MAGI, the three computers that decide together in *Neon Genesis Evangelion*. Magi is not
affiliated with that work or its owners, with Anthropic or with OpenAI: see [TRADEMARKS.md](TRADEMARKS.md).

## Before you start

Employees are real Claude Code and Codex sessions. They read, write and run things on your computer.

- **A new employee acts without asking** ("Bypass permissions"): files anywhere, commands, every tool your own Claude
  Code or Codex has. An office that stops at every step gets little done, so that is the default; it is also the most
  trust there is to give. To start lower, pick another permission in the New project or hire form, or for every new
  hire in Settings > New employees > Permission.
- The work counts against your own Claude and Codex plans. Magi adds no cost and makes no model calls of its own.
- Give each project a folder of its own. Do not point one at your home folder.

The four permissions, as the window names them and as the terminal spells them:

| In the window | In the terminal | Claude | Codex |
|---|---|---|---|
| Bypass permissions | `bypass` | Never asks. Files anywhere, commands, every tool of your Claude Code | Never asks. Files anywhere and commands, outside Codex's sandbox |
| Ask before commands | `edit_run` | Edits files in its own folders; asks you before a command or any other step | Not offered: Codex cannot ask |
| Edit files, no commands (Codex: Work inside its folders) | `edit` | Edits files in its own folders; commands and other tools are refused | Edits files and runs commands inside its own folders, kept there by Codex's sandbox |
| Read only | `read_only` | Reads its folders; changes and runs nothing | Reads, and runs commands that change nothing, inside Codex's sandbox |

## What you need

- A Mac for the window and the app (the engine and the terminal commands use nothing Mac-only, but are untested elsewhere)
- [Node](https://nodejs.org) 24 or newer, on your PATH (built and tested on Node 26; the engine is TypeScript run
  directly by Node, with no build step and no runtime dependency). `node --version` says which you have.
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code/overview) (`claude`),
  [Codex](https://developers.openai.com/codex/cli) (`codex`), or both, installed and signed in by you in your own
  terminal. One is enough: an office with only Claude never misses Codex. Magi finds them on your PATH and asks each
  one itself whether it is signed in (`claude auth status`, `codex login status`); it reads no login file.

Google's Antigravity (`agy`) is listed in Settings so you can see whether it is there, but no employee runs on it yet.

## Quick start

```sh
git clone https://github.com/Lakao456/magi.git
cd magi
npm install                       # Electron's package for the window, what the window is built from, and the type checker
npm run build:mac -- --install    # fetches Electron once (about 100 MB), builds the window and Magi.app, puts it in ~/Applications
```

Open **Magi** from Spotlight, Launchpad or the Finder. To try it without installing anything, `npm run ui:build` once
(it builds the window's pages into `app/ui/dist`) and then `npm start` opens the same window straight from this folder. Without `--install` the app is only built into `dist/`, and the build prints
the line that opens it.

The first time:

1. The window says "Welcome to Magi". Press **Check Claude and Codex**: Settings > Connections shows whether each was
   found and is signed in. "Sign in…" opens Terminal with that program's own sign-in command; Magi is told nothing.
   "Test all" sends each program one small real message, which counts against that plan.
2. Press the **+** beside "Projects" (or **New project…** on the welcome screen). Give the project a name and, if the
   work already has a folder, that folder. Leave the folder empty and Magi makes one in `~/Magi/teams/`. Choose the
   manager's permission there. The project comes with that manager.
3. Click the manager on the left and write to it. Point at a person or a project to get a **+** that hires someone
   under them, and at a project for a **…** that shows its folder and brief, renames it or ends it.

That is a whole office. An orchestrator above the managers (Settings > Company > Add…) and shared notes are optional;
both are described under [The company](#the-company).

Your office is kept in `~/Magi` (set `MAGI_HOME` to move it; keep it on a local disk that is not synced). Magi writes
one file of its own into each project folder: `OFFICE.md`, the project's notes that every employee on it reads first.
To update, `git pull`, quit Magi, and run the build line again.

To remove a project, end it from its **…** (its people move to the Archive; its folder and files stay). To remove Magi:
quit it, delete `~/Applications/Magi.app`, this folder, and, if you do not want the chats any more, `~/Magi`. If you
built with `--login`, switch "Open when I log in" off in Settings first.

## From a terminal

`bin/office` is the command for everything the window does (`bin/magi` is the same command). Put `bin` on your PATH or
make an alias to it.

```sh
npm test                         # 83 tests with stand-in employees: no model calls, no cost
bin/office selftest              # one small real call to each program

bin/office project add Demo /absolute/path/to/a/folder --share /absolute/path/to/shared/notes
bin/office hire Demo lead   --vendor claude --tier manager
bin/office hire Demo writer --vendor claude --as writer --model haiku      # joins under the manager
bin/office hire Demo critic --vendor codex  --as critic
bin/office talk lead             # a live chat: type, read the answer, answer yes or no when asked
```

`bin/office` with no arguments lists every command. `office send` and `office run` do the same as `talk` without the
live prompt.

`npm run test:live` runs the real programs through a three-level job, the folder rules, memory across turns, pictures by
path and a cut-and-resume, inside a throw-away folder (about twenty short turns of plan). `npm run test:carry` makes a
throw-away Claude Code conversation, carries it over and checks everything in the next two sections (about six).
`npm run test:window` walks a hidden window through every screen on a made-up office and saves pictures.

`npm run drive -- start` opens the window on a throw-away office with a stand-in for Claude, and lets a test or an
agent work it like a person: `look`, `shot`, `click`, `type`, `key`, `choose`. `npm run drive` lists the commands.
Such a run sees nothing of yours: it gets empty Claude and Codex folders of its own, so no skill, plugin or earlier chat
of yours shows in it. One thing to know when you use the terminal on a run's office (`MAGI_HOME=<run>/home bin/office
...`): `office run` and `office talk` start the real programs unless `MAGI_CLAUDE_BIN`, `MAGI_CODEX_BIN` and
`MAGI_AGY_BIN` point at stand-ins, the way the driver sets them for the window.

## The Mac app

```sh
npm run build:mac -- --install --login    # build, put it in ~/Applications, start it with the Mac
```

"Magi" then opens like any other app. Closing its window leaves it running in the menu bar, where it shows how
many things wait for you; turns keep running. Started at login it stays in the menu bar until you open it. Quit it from
the menu bar icon or with Cmd-Q. The login item is one file in `~/Library/LaunchAgents`; switch it off in Settings, in
the app's menu, or in System Settings > General > Login Items. Leave out `--login` to skip it, and `--install` to only
build into `dist/`.

The app is the Electron copy in this folder with the program's own files inside, signed for this Mac only. It still
runs the office on this Mac's Node and your own `claude` and `codex`. After a rebuild macOS may ask again for access
to folders, because a build signed this way counts as a new app.

**Updating while it runs.** Quit the app, build and install, open it again. A turn that was running when you quit is
marked interrupted and waits for your Resume; nothing re-runs by itself, and every chat carries on from its own saved
conversation. A window that is opened again while the program from before the update is still running says so
instead of half-working.

## The window

```sh
bin/office window                # or: npm run app, or the Mac app
```

One window on the whole company, on the same data folder as the terminal:

- **Left, the team:** Inbox (everything that needs your answer), the team graph, the archive, then the company and
  every project with its people and a word for anyone who is working, paused or waiting for you. Point at a project or
  a person for a "+" that hires under them, and at a project for a "…" with its brief and folder, a new name, or its
  end; the "+" beside "Projects" starts a new project with its manager. At the bottom: the turns each program has run
  today (and the share of your plan, where the program reports it), and Settings.
- **Middle:** one tab per chat. A chat shows who instructed whom and each answer. A finished turn is one grey line
  ("Worked for 2 min") that opens to its steps and the tokens it read and wrote; a running turn shows its steps as
  they happen. The box at the bottom takes files, and sets the model, the effort and the permission for that employee.
  Rename (which also moves a worker under someone else), Pack chat, Remote, Pause and Let go appear when you point at
  the chat's header.
- **Inbox:** everything that waits for you in one list: permission requests, what the office is holding, reviews,
  suggestions to hire, new answers, and chats that were cut off and wait for a Resume.
- **Right:** what the employee has shown you (pictures, clips, snippets, links, pages), or its numbers for today.
- **Both side panels** can be dragged wider or narrower, and shut: drag past the narrow end, press Cmd-B (team) or
  Opt-Cmd-B (right), or use the buttons in the top bar. Double-click a divider to reset it.
- **Settings:** the programs the office runs on, whether each is installed and signed in, "Sign in" (opens Terminal
  with that program's own sign-in), the orchestrator and the shared notes, the connectors, skills and plugins your
  employees get, what a new employee starts with and what each permission means, the limits, start at login, and
  bringing in a packed chat.

Colour means one thing each: amber is waiting for you, red is something that has stopped for good. A turn that ran
out of time or failed and was tried again stays grey.

The window runs the turns while it is open, so `office talk` and `office run` in a terminal say that it does and stop,
rather than run a second set of turns (and the window says so if a terminal got there first). Every other command
works beside it: `office status` reads, `office send` hands mail to the window, which runs it at once, and a change
such as `office hire`, `office conclude` or `office share` takes effect at once and shows in the window within a second
or two.

What the window is built not to do:

- **No network and no web content.** The page is loaded from the program's own folder under a strict content policy,
  every other request is cancelled, and the page cannot open a window or navigate. It talks to the engine through one
  short list of named requests; the engine runs in its own Node process, connected by a private channel, with no port.
- **Everything an employee wrote is shown as plain text.** Nothing from a chat is ever treated as page markup, and the
  same screen-safe cleaning the terminal uses is applied before anything reaches the page.
- **A yes cannot be clicked by accident or by surprise.** A permission card shows the whole request. "Allow" stays off
  for two seconds after the card appears and, for a long request, until you have scrolled to its end; the engine checks
  both again. Each button is tied to one request, and there is no keyboard shortcut for yes.
- **What it can change is a short list.** Send, answer, stop, pause, resume, let a worker go, restore; hire, start a
  project, change its name and brief, end it; rename a person or move a worker under someone else in its project; seat
  the one orchestrator; an employee's model, effort and permission; the settings above. Letting an employee change the
  office's own program (`--office-code`) stays in the terminal, and a project's folder never changes. What employees
  may read beside their project's folder is widened in one way only: Settings > Company > "Choose…" opens the Mac's
  own folder dialog for the vault, then asks you to confirm the folder, who will read it and who may write there. The
  page cannot pass a folder or answer those dialogs. Any other folder is shared from a terminal (`office share`).
- **Files are opened by the office, not by the page.** The page names an item by its id, never by a path. Only pictures
  and clips are displayed; documents of safe kinds can be opened, and anything that could run is only shown in its
  folder. A file is judged by where its name really leads, so a link named like a picture that points at a program is
  neither displayed nor opened. "Open" hands the other app a read-only copy kept in the window's own folder (up to
  1 GB), so nothing can be swapped in under the name between the check and the opening. To work on the file itself,
  use "Show in folder".

`npm run test:window` builds a made-up office in a temp folder, walks a hidden window through every screen with a
stand-in for the claude program, checks the rules above that can be checked, and saves a picture of each screen
(give it a folder name to keep them). No model call, and the real office is not touched.

There are two windows for now. The one that opens is built from `app/ui` (React, Tailwind and shadcn/ui on Base UI).
The first window (`app/renderer`, plain pages with no build step) is kept as a way back: **View > Use the Classic
Window** switches between them, and `MAGI_WINDOW=classic` (or `ui`) decides for one run. Both are the same office seen
through different pages, so switching never touches a running turn, and a copy of the source where the new window has
not been built yet opens the first one. `MAGI_WINDOW=classic npm run test:window` walks the first window the same way.

## The company

| Tier | How many | Reports to | How long it stays |
|---|---|---|---|
| Orchestrator | none or one | you | once added, for the life of the company; it cannot be let go |
| Project manager | one per project | the orchestrator, or you when there is none | until you end the project |
| Worker | any number | its project's manager, or another worker | comes and goes |

A new office has projects and nothing above them: you write to each manager yourself. **An orchestrator** is one more
employee who sits above the managers, takes what you want and passes each request to the right one. Add it in
Settings > Company. It gets a small project of its own, "Company", and the managers report to it from then on.

**Shared notes (a vault)** are folders a project may read beside its own, an Obsidian vault for example. Nothing is
shared until you say so, from a terminal: `office project add ... --share <folder>` when the project is made, or
`office share <project> <folder>` later (`office unshare` takes it away). Everyone on the project may read there;
writing is a right of its own (`--vault-write`, which managers and the orchestrator have). What the orchestrator's
project shares is offered to each new project made in the window.

One case is refused outright. Codex keeps an employee in with a single sandbox, which cannot close a folder inside
the one it opens. So a folder is not shared where it overlaps the working folder of a Codex employee who may change
files but has no vault right, and nobody is hired, changed or restored into that position afterwards (someone
restored comes back read-only, with a note saying why). Give the vault right, make them read-only, or pick another
folder.

With an orchestrator, one vault for the whole office can also be chosen in the window (Settings > Company). It takes
the place of the old one in every open project that read it, and whatever else such a project shares stays; when
there was none, every open project that shares nothing gets it. A project that never read the vault is left as it
is. The vault is never a folder inside the office's own data folder, and when a project's own folder overlaps it the
box says so: there, only employees with the vault right can change files with their file tools. A project that concluded while it
shared the old vault loses it with the change, so reopening never brings back a folder you stopped sharing; it is not
given the new one either (share it again with `office share` once it is open). Turns
that are running keep what they started with. The box you confirm names who may write there, and, apart, everyone on
`bypass`: their commands reach files anywhere, whatever is or is not shared.

**Categories** sort projects by the kind of work: your job, your side projects, everyday life. An office has none
until you make one, and a project sits in one category or in none. From a terminal: `office category add <name>
--purpose "..." --persona "..."`, or `office category template magi` for a ready-made three (Melchior for work,
Balthasar for passion projects and research, Casper for everyday life; the wording is a start and every line can be
changed with `office category set`). `office categories` lists them, `office category move <project> <category|none>`
puts a project in one, and `office category order` sets the order; the first is home. The engine and the app's
confirmation boxes are in place; the window's own pages for categories are not built yet.

- **A persona.** Everyone in a category's projects is told its name, its purpose and how work is done there, as part
  of what every employee starts with. Claude reads that on every turn, so a change holds from the next one; a Codex
  conversation that is already running is sent the change as office mail. The orchestrator takes on no persona: it
  is told which manager sits in which category.
- **Mail stays inside.** Project managers are each other's peers inside one category only (those in no category,
  among themselves). What crosses from one kind of work to another goes through the orchestrator, or over a direct
  line you set.
- **Notes of its own.** `office category vault <name> <folder>` gives a category its own notes folder. Its projects
  read that folder in the office vault's place, and no project outside the category is given it, a folder inside it
  or one that holds it: not as the office vault, a shared folder, a project's own folder or an employee's working
  folder. So the folder has to stand apart: one that lies inside the office vault, or that a project elsewhere
  already works in or reads, is refused by name. Moving a project in or out swaps what it reads, and the command (in
  the app: a box you confirm) says which folders; a project that works inside a category's notes stays in that
  category. This is what employees are given and told, not a lock: an employee on `bypass` can reach any folder on
  the Mac through a command.

Removing a category (`office category remove <name>`) lets nobody go: its projects stay, in no category.

**Old chats tidy themselves.** Nothing is deleted, and everything below can be undone.

- A worker's chat nobody has used for 14 days **goes to sleep**: it is kept whole and moves under one folded line,
  "Asleep", in its project. Writing to it wakes it (so does a colleague's message; an office notice does not).
  Managers and the orchestrator do not sleep, nor does a worker with people under it, and nobody with mail waiting
  or a turn running is put away.
- A chat asleep and unused for 30 days is **sorted**: the orchestrator (without one, each project's manager for its
  own project) gets the list with its next turn and says, with a reason for each, which chats the work will come back
  to and which can go. It can name only the chats on that list (forty at a time), and only in the turn that brings
  it. A chat it keeps is marked **Kept** and no later tidy-up touches it: it stays asleep until it
  is written to. A chat it lets go moves to the Archive with the reason, and Restore brings it back with the
  conversation it had. The office never starts a turn for this by itself; the button on the "Asleep" line asks for
  the sorting now.
- You can mark any chat to keep, put one to sleep or wake it from its row in the window, or with
  `office set <who> --keep on|off` and `--asleep on|off`. A chat you mark is never let go by a tidy-up.
- What each turn did and said is kept for good. Only the raw output its program printed is removed, 14 days after
  the turn ended.

The three numbers are on the Settings page and in `config.json` (`sleepAfterDays`, `sortAfterDays`, `keepRawDays`;
0 turns that part off).

- `office archive <who>` lets a worker go. Its whole chat moves to the **archive**, its reports move up one level, mail
  it never read is dropped. `office hire ... --replaces <name>` does that and seats a new employee at the same desk.
- `office archive` is the archive page: everyone who left, with their last words, and the projects that concluded.
  `office chat <id>` reads an archived chat; `office restore <id>` brings the employee back with the conversation it had.
- `office conclude <project>` (in the window: the project's "…", then End project) ends a project: its manager and
  staff go to the archive, its folder stays as it is. `office reopen <project>` (in the window: Archive, then Reopen)
  opens it again and brings its manager back; its workers are restored one by one.
- A project has a folder to itself: a second project in a folder another one works in is refused, so that two teams
  never write over each other's notes. A project made from a terminal starts with nobody; its first hire with
  `--as manager` (in the window: "Give it a manager") runs it.
- Restoring someone seats whoever worked under them back under them, unless you moved those people since.

## What a new employee starts with

| | Nothing said | Why |
|---|---|---|
| Permission | `bypass` ("Bypass permissions"): acts without asking | Set in Settings, per project and per hire, or in a chat's message box |
| Model | Opus for the orchestrator, managers and workers | Sonnet only for `--as runner`: small, repeated, least critical work |
| Setup | Your whole Claude Code setup (connectors, skills, plugins, hooks) | Goes with `bypass` and `edit_run`; `edit` and `read_only` hires are lean |
| Shared notes | The orchestrator and managers may write to folders their project shares, if it shares any | Workers keep project notes and report up; the manager decides what is written down for good |

`bypass` is Claude Code's own bypass mode and Codex's `--dangerously-bypass-approvals-and-sandbox`: **no step is asked
about, paid tools included**. What is left is the house rules and the fence around the office's own files, and a
command can get around a fence that only stops the file tools. Pick `edit_run` for someone who should ask before
commands, `read_only` for a critic. Opus uses a plan's allowance faster than Sonnet.

Any employee can **suggest a hire** when a conversation grows past its job, goes deep on a side topic or branches: a
card appears in its chat and in the Inbox with a name, a job and a hand-off. You press Hire (and may change anything
first) or Dismiss. Employees never hire by themselves.

The employee who suggests a hire also writes its job and its first message, so the new one starts with **no more
permission than the suggester has**. You can give more in the form: it says so beside the choice, and only that
deliberate choice goes through. Hiring on Codex from a Claude employee below bypass always counts as more, because
Codex runs commands even when it only reads. Files the suggester attached are listed whole on the card and in the form;
untick any you do not want handed over. A suggester on bypass, the usual case, changes nothing.

## Remote Control and the program itself

"Remote" in a chat's header puts that employee out in a Terminal window on this Mac:

- **Open on Remote Control** (Claude): the conversation is resumed with Claude Code's Remote Control switched on, under
  the employee's name, so you can carry on from your phone or claude.ai/code.
- **Open in Terminal** (Claude or Codex): the program's own screen for this conversation, with everything it offers
  (artifacts, image generation, connectors, plugins).

While an employee is out, the office holds its mail and starts no turns for it. "Take back" in the chat, or closing
the Terminal window, brings it back and the waiting mail is delivered. The sitting uses your whole setup, whatever the
employee's own is, and a folder that program has not seen before asks its usual trust question.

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

## Keeping a chat, or moving it to another Mac

```sh
bin/office pack writer                    # writer.magi: what was said, and what the employee remembers
bin/office unpack writer.magi Demo      # on this Mac or another: a new employee that carries on from it
```

The same two are in the window: "Pack chat" in a chat's header, "Bring in" in Settings. A packed chat holds the chat,
the employee's name, job and model, and the vendor's own conversation record. No login is in it. Treat the file like
the chat itself: it holds everything that was said.

Only bring in a file you packed yourself or trust: it decides what the new employee remembers and was told. For that
reason someone brought in **asks before commands** even when your own hires act without asking (`edit_run`; a Codex
employee, who cannot ask, joins `read_only`), and works in the project's own folder. Raise the permission in the
chat's message box once you are happy with it. The folder the file names is used only when you tick it in the dialog
(in the terminal: `--keep-folder <folder>`, typed as `office unpack <file>` prints it); it is shown as the disk
resolves it, and that exact path is what you agree to.

## Asking you first

Only employees who are **not** on `bypass` ask. An employee with the `edit_run` permission and your own setup (every carried-over chat) edits files in its own folders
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
- **Lean when you ask for it.** A Claude employee hired with `edit` or `read_only` (or `--profile lean`) starts with
  about 7,000 tokens of context instead of the 60,000 a full personal setup can load: no plugins, no skills list, file
  tools only, confined to the project folder and the shared folders. Shared folders are read-only unless you allow an
  employee to edit them.
- **Every chat is its own saved conversation.** The office keeps the vendor's conversation id per employee and resumes
  it each turn, the way the Claude and ChatGPT apps keep a chat. Changing or restarting the office does not touch them.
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
| Duplicate | An employee sends another the same message again in the same task within 10 minutes (same kind, words and files) | Delivered once. A turn's final answer and what you send yourself are always delivered, even twice |
| Daily limits | Turns per employee, per project, per vendor | You are asked once: the mail waits until tomorrow, or you allow 10 more. A turn that never started (the program is not installed) is not counted |
| Failures | Two failed tries per message; three failed turns in a row | You are asked; the employee is paused |
| Turn time | A turn longer than 3 hours, or silent for 30 minutes | Cut and tried again once; then you are asked |
| Plan limit / signed out | The vendor says so | That vendor pauses; its mail waits; the other vendor keeps working |
| Stop | `office stop`, or a file called `STOP` in the data folder | Running turns are cut; mail stays queued |
| Crash | The office closed mid-turn | On the next start the turn is marked interrupted and its mail is back in the queue. Nothing re-runs by itself |

## Layout

```
bin/office, bin/magi        the command, under either name
engine/src/engine.ts        the office: queue, routing, guards, tiers, the archive, permission requests, recovery
engine/src/store.ts         SQLite (node:sqlite) plus an append-only journal of every message
engine/src/handbook.ts      the two texts every employee gets: the handbook and the wake-up
engine/src/importer.ts      finding Claude Code conversations and carrying them over
engine/src/adapters/        one file per vendor, all on the same contract (claude, codex, and a fake for tests)
engine/office-tool/         the shared tool server (plain Node, no dependencies)
engine/src/cli.ts           the terminal front end
engine/src/host.ts          what the window may ask the office, and what it is told back
engine/src/pack.ts          a chat in one file, and back
engine/src/remote.ts        an employee out in a Terminal window (Remote Control, or the program itself)
engine/src/templates.ts     the ready-made jobs: orchestrator, manager, writer, critic, runner and the rest
app/main.cjs                the window's own process: the page's guard, files, menus, menu bar icon (Electron)
app/build-mac.mjs           builds and installs the Mac app
app/login.cjs               start at login
app/env.cjs                 finding Node and the vendor programs when started from the Finder
app/files.cjs               reading and opening a file an employee has shown, without trusting its name twice
app/preload.cjs             the three functions the page is given
app/ui/                     the window's pages: React, Tailwind and shadcn/ui on Base UI, built into app/ui/dist
app/renderer/               the first window, kept as a way back: plain modules, no framework, no build step
app/test/shots.ts           the walk-through test with pictures
app/test/drive.mjs          the window worked without a mouse (look, click, type), on a throw-away office
engine/test/                stand-in tests; engine/test/live/ for the real programs
docs/window.png             the picture at the top of this page (made by the walk-through test, on a made-up office)
LICENSE, NOTICE, licenses/  Apache License 2.0, other people's notices, and their licence texts
TRADEMARKS.md               what you may do with the name and the icon
```

Adding a vendor means writing one adapter file.

## Your own settings

`~/Magi/config.json` overrides the defaults in `engine/src/config.ts`. Useful keys:

```json
{
  "maxConcurrent": { "claude": 2, "codex": 2 },
  "vendorDailyCalls": { "claude": 300, "codex": 300 },
  "approvalWaitMs": 600000,
  "extraRules": ["A rule of your own that every employee must follow."],
  "claudeSettings": { "hooks": { "PreToolUse": [] } }
}
```

The limits (`maxConcurrent`, `vendorDailyCalls`, `callTimeoutMs`, `quietTimeoutMs`, `vaultRoundDays`), the tidy-up
(`sleepAfterDays`, `sortAfterDays`, `keepRawDays`) and what a new
employee starts with (`defaultModels`, `defaultPermission`) are also on the window's Settings page.

`claudeSettings` is handed to every Claude session, lean or with your own setup, so a guard hook you put here is never
left out. Employees with your own setup also get the hooks in your own Claude Code settings.

## Notes for Windows

Nothing in the engine is Mac-only: paths come from `node:path`, stopping a turn uses `taskkill /T` there, permission
requests use a named pipe instead of a socket file, and the tool server is started with the same Node that runs the
engine. Not yet tested on Windows.

## Limits to know about

- Only Claude Code conversations can be carried over. Codex and chat-app conversations cannot.
- Only Claude employees with your own setup can ask before a step, and only when they are not on `bypass`. Lean
  employees have no command tools; Codex runs commands inside its own sandbox and has no way to ask.
- Codex turns run without your Codex settings, so its own connectors and image generation are there only when the chat
  is opened in Terminal.
- A carried-over chat loads your whole Claude Code setup on every turn (about 60,000 tokens, cached after the first).
- Codex can read any file the user can; its sandbox only limits writing. House rules tell it where not to look.
- The Codex command line is an alpha that updates by itself, so the self-test runs a real call and checks the shape of
  the answer.
- Employees cannot hire. They suggest; every hire is yours, from the window or the terminal.
- The office never starts a turn by itself after a restart: interrupted turns wait for Resume.
- The window and a terminal chat cannot both run turns at once: whichever opened the office first holds it.

## Licence and name

The code is under the [Apache License 2.0](LICENSE): use it, change it and share it, with the notices kept. The licence
does not cover the name: what you may do with "Magi" and the icon is in [TRADEMARKS.md](TRADEMARKS.md), and other
people's notices are in [NOTICE](NOTICE). There is no warranty. Employees act on your computer with the permission you
give them, and what they do there is yours to answer for.

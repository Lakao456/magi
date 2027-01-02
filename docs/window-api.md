# Magi window API

The contract between the window (the renderer) and the rest of Magi. Written from `app/preload.cjs`, `app/main.cjs`,
`engine/src/host.ts`, `engine/src/engine.ts`, `engine/src/types.ts` and the current window in `app/renderer/`.
A window coded against this file does not need to read the engine.

## 1. The bridge

`app/preload.cjs` exposes one object, `window.office`. The page has no Node, no files and no network.

| Member | Signature | What it is |
|---|---|---|
| `platform` | `string` | `process.platform` of the app (`'darwin'` on a Mac). |
| `call` | `(method: string, args: unknown[]) => Promise<Envelope>` | Ask the office (the engine). Only the methods in section 3. |
| `desk` | `(action: string, args: unknown[]) => Promise<Envelope>` | Ask the desktop (the app's main process). Only the actions in section 4. |
| `on` | `(fn: (ev: object) => void) => void` | Hear events (section 5). |

- `args` is an array of positional arguments: `call('chat', [id])`. Anything that is not an array is sent as `[]`.
- `on` adds a listener each time it is called and returns nothing: a listener cannot be removed. Call it once and fan
  out in the page. An exception thrown by `fn` is caught and written to the console.

**Results and errors.** Both functions resolve, they do not reject, with an envelope: **`{ ok: true, result }`** or
**`{ ok: false, error }`** (`error` is a string). The current window wraps both (`call` and `desk` in
`app/renderer/state.js`) so that `ok: false` becomes a thrown `Error(error)`; a new window should do the same. Below,
"returns" means `result` and "refuses" means `ok: false`. `error` is a sentence written for the owner, to be shown as
it is (the current window puts it in a toast, or beside the form that was sent). There are no error codes. The
promise itself rejects only if the IPC fails.

Every result is plain JSON. Results of `call` cross a JSON channel from the office process: `undefined` becomes `null`,
and every string and key has invisible and control characters removed (`clean()`), line break and tab excepted.
Times are milliseconds since the epoch. Ids are opaque strings of at most 80 characters.

Refusals any request can get:

| `error` | When |
|---|---|
| `The window may not ask for that.` | `method` is not in `PAGE_MAY`, or `action` is not a key of `DESK`. |
| `Not allowed.` | The request did not come from the window's own page (`office://app/...`). |
| `The office is not running.` | The office process is not up (`state` is not `ready`). |
| `The office closed.` | The office process ended while the request was waiting. |
| `The window sent a name the office cannot use.` / `Fill in the name first.` / `That name is too long: 80 characters at most.` | An id argument is not a string, is blank, or is too long. Ids are checked with the word "name". |
| `No such employee.` (also `request`, `guard`, `review`, `project`, `message`, `suggestion`, `turn`, `item`) | The id names nothing. |
| `Not in a driven test run: ...` | A `desk` action in `NEEDS_A_PERSON`, in a run started with `MAGI_DRIVE`. |

No request has a timeout. `selfTest`, `connections` and `capabilities` run other programs and can take many seconds.

**`PAGES_VERSION`** (now `4`) is a whole number kept in two places: `app/main.cjs` and the window (`app/renderer/app.js`).
It "goes up whenever the pages start to need something new from this program". The window's first act is
`desk('about')`; unless `result.pages` equals its own number it draws only "Magi was updated while it was open. Quit
Magi and open it again" and asks for nothing else. (A window file can be newer than the main process still running.)

## 2. Shared shapes

```
Vendor         'claude' | 'codex'
Permission     'read_only' | 'edit' | 'edit_run' | 'bypass'      weakest first; Codex has no 'edit_run'
Tier           'orchestrator' | 'manager' | 'worker'
EmployeeStatus 'idle' | 'working' | 'paused' | 'interrupted' | 'blocked' | 'archived'
RunStatus      'running' | 'ok' | 'error' | 'stopped' | 'timeout' | 'interrupted'
ErrorKind      'auth' | 'limit' | 'model' | 'timeout' | 'stopped' | 'format' | 'missing' | 'other'
MessageKind    'instruction' | 'report' | 'question' | 'answer' | 'note' | 'review_request' | 'verdict' | 'system'
MessageState   'queued' | 'delivered' | 'handled' | 'failed' | 'held' | 'dropped'
GuardKind      'round_cap' | 'chain_limit' | 'pair_rate' | 'budget' | 'failed_delivery' | 'duplicate' | 'missing_files' | 'blocked' | 'unanswered'
LiveEntry      { kind: 'text', text, at }                           text is at most 8000 characters
             | { kind: 'step', tool, summary, at, done, ok }        ok: true, false or null (not known)
```

The owner's id is `'user'` and the owner's name is `'owner'`; a few fields say `'you'` instead (noted below). Mail the
office writes itself has `fromId: 'office'` and the name `'the office (automatic)'`.

**Employee row** (`row()` in host.ts; in `status().projects[].employees[]` and `chat().employee`):

| Field | Type | Meaning |
|---|---|---|
| `id`, `projectId` | string | |
| `name` | string | Its address. Up to 24 letters, digits, `-` or `_`, starting with a letter. |
| `title`, `description` | string | What it is, and its job. |
| `vendor`, `model`, `effort` | Vendor, string, string | `effort` can be empty. |
| `managerId`, `manager` | string or null, string | `null` = reports to the owner; `manager` is then the literal `'owner'`. |
| `tier`, `status`, `statusNote` | Tier, EmployeeStatus, string or null | `statusNote` is a sentence on why it is in that status. |
| `permission`, `profile` | Permission, `'lean'`, `'standard'` or `'full'` | `profile` is an engine detail the current window does not show. |
| `officeCode` | boolean | May change the office's own program. Never set from the window. |
| `vaultWrite` | boolean | May write to the project's shared folders. False when the project shares none or it is `read_only`. |
| `archivedAt`, `sessionTurns` | number or null, number | Turns in its current conversation. |
| `asleepAt` | number or null | Set while the chat is asleep: unused for a while, kept whole, out of the way. Mail from a person or a colleague wakes it; an office notice does not. Workers only. |
| `keep`, `keepNote` | boolean, string or null | Marked to stay: no tidy-up lets it go. `keepNote` says who marked it and why (`<name>: <why>`, or `Kept by you.`). |
| `notOpened` | boolean | A chat carried over from outside that has not had a turn here yet. |
| `queued` | number | Messages waiting for it. |
| `limit` | string or null | Set when mail waits and a daily limit holds it: `<who> reached today's limit of N turns`. |
| `unread` | number | Answers it sent the owner that are not read yet. Not a decision. |
| `waiting` | number | Its open approvals + guards + reviews with the owner + proposals. |
| `remote` | `{ mode: 'remote' or 'terminal', since, ending }` or null | Its chat is open in a terminal: the office sends it nothing meanwhile. `ending`: it was asked back. |
| `callsToday`, `contextTokens` | number, number or null | Turns since local midnight; conversation size at its last turn. |
| `lastRunAt`, `lastRunStatus` | number or null, RunStatus or null | |
| `reports` | number | Direct reports (0 when archived). |
| `live` | number or null | Start time of the turn running now. |

**Waiting cards** (in `inbox()` and `chat()`):

- Approval: `{ id, employeeId, employee, tool, createdAt, text, long, canAlways, waitMs }`. `text` is everything that
  would run: `tool: <name>`, then one `key: value` line per field, continuation lines starting with `| `; show it whole.
  `long`: `text` is over 6000 characters, so `decide` needs `read: true`. `canAlways`: "always allow" may be offered
  (never for Bash, Write, Edit, MultiEdit, NotebookEdit, PowerShell). `waitMs`: what is left of the 2000 ms before a yes counts.
- Guard: `{ id, kind, employeeId, threadId, pairKey, detail, state: 'open' or 'resolved', resolution, createdAt, employee }`.
  `detail` is the sentence to show; `employeeId` and `employee` (its name) can be null.
- Review: `{ id, requesterId, reviewerId, title, files, state, comment, threadId, createdAt, decidedAt, requester }`.
- Proposal (a suggestion to hire): `{ id, employeeId, runId, name, title, job, brief, files, why, state, hiredId,
  createdAt, decidedAt, by, vendor, reportsTo, caps }`. `by` and `vendor` are the suggester's name and program;
  `reportsTo` is a name or `'owner'`; `caps` is `{ claude: { most, start }, codex: { most, start } }`: `most` is the
  highest Permission the hire may get without `raise` (null = none on that program), `start` the one to preselect.

## 3. `call` methods

All 40 names in `PAGE_MAY`. Nothing else in host.ts is reachable from the page (`itemRef`, `projectFolder`,
`remoteStart`, `packTo`, `packInfo`, `unpackFrom`, `vaultPlan`, `vaultSet`, `movePlan`, `moveSet`, `categoryRemovePlan`,
`categoryRemove`, `categoryVaultPlan`, `categoryVaultSet` and `close` are for the main process only).

### 3.1 Reading

**`status()`** returns the whole office in one object:

```
{ home, defaultPermission,   the data folder; what a new employee may do when the hire does not say
  stopped,                   true while "Stop all" is in force
  vendors: [ { vendor, state, detail, until, version, planUse, planResetsAt, checkedAt, callsToday, dailyCap } ],
  totals: { working, waiting, unread, blocked, cut, callsToday, archived,
            asleep, sortable },     sleeping chats; those asleep long enough to be sorted (see `sortNow`)
  categories: Category[],    in the owner's order; empty until one is made (section 3.6)
  projects: [ { id, name, folder, brief, shared: string[],
                categoryId,         the category it sits in, or null for none
                archived,           how many of its people are in the archive (their rows are in `archivePage`, by `projectId`)
                employees: EmployeeRow[] } ] }
```

- `vendors` is always claude then codex. `state`: `'unknown'`, `'ok'`, `'signed_out'`, `'limited'`, `'broken'` or
  `'missing'` (not installed). `until`: when a `limited` plan resets. `planUse`: 0..1 or null. `dailyCap`: 0 = none.
- `totals.waiting` counts decisions (approvals, guards, reviews, proposals); `unread` counts answers; `cut` counts
  employees with status `interrupted` (cut off when the office last closed; they wait for `resume`).
- `projects` holds active projects only and `employees` leaves out the archived. `shared` are extra folders it may read.

**`chat(employeeId)`** returns one employee's desk. Works for archived employees too.

| Field | Meaning |
|---|---|
| `employee` | Employee row. |
| `project` | `{ id, name, folder, brief, shared, categoryId }` or null. |
| `chain` | `[{ id, name, title }]` from the top of its reporting line down to itself (at most 12). |
| `entries` | The chat, oldest first; see below. Its last 200 messages and last 200 turns; there is no paging. |
| `below` | Ids of its direct reports. |
| `items` | What it has shown, newest first; see below. |
| `approvals`, `guards`, `reviews`, `proposals` | Its open waiting cards (section 2). |
| `permissions` | The levels it can be given, strongest first. |
| `live` | `{ runId, startedAt, log: LiveEntry[] }` while a turn runs, else null. |
| `stats` | Today: `{ calls, failed, workMs, tokensIn, tokensCached, tokensOut, hours }`; `hours` has 24 turn counts by hour of start. |
| `models`, `efforts` | What its model and effort pickers offer (current value included). |

Entries, sorted by `at` (ties: mail, asked, turn):

```
{ type: 'mail',  at, direction: 'in' | 'out', from, to, message }
{ type: 'asked', at, id, tool, text, state: 'allowed' | 'denied', note }
{ type: 'turn',  at, run, sentTo: string[], mood?, after? }
```

- `mail`: `direction` is `'in'` when it was sent to this employee. `from` and `to` are names, `'you'` for the owner.
  `message` is the stored record: `{ id, fromId, toId, kind, body, files, threadId, replyTo, depth, state, attempts,
  runId, originRunId, guardId, note, auto, passive, createdAt, deliveredAt, handledAt, nudgedAt, escalatedAt }`.
  `note` is the office's remark on it (why it was dropped, a missing file). `at` is `createdAt`, except that mail it
  wrote during a turn sits at that turn's end. A turn's final answer is not listed as mail: the turn shows it.
- `asked`: a permission request that was answered. `text` is cut to 600 characters; `note` is the owner's reason.
- `turn`: `run` is `{ id, employeeId, vendor, status, errorKind, error, text, sessionId, usage, startedAt, endedAt }`,
  `text` being its final words. `usage` is null or `{ inputTokens, cacheRead, cacheWrite, outputTokens, contextTokens,
  requests, listCostUsd, sessionTotal? }`. `sentTo`: who the answer was routed to (`'you'` for the owner). A turn in
  progress is listed with `status: 'running'`; the current window skips it and draws `live` instead.
- `mood` and `after` exist only when `run.status` is neither `ok` nor `running`. `mood`: `'quiet'` (the office is
  dealing with it), `'resume'` (waits for `resume`), `'stopped'` (stopped for good, needs the owner). `after` is a
  short phrase to add, such as `tried again`, or empty.

Items: `{ id, runId, kind, title, ref, text, peek, createdAt, isFile, present, media, openable, link }`. `kind` is
`image`, `video`, `snippet`, `link`, `html` or `file` as the employee named it. `ref` is an absolute path or a URL;
`text` is a snippet's own text; `peek` is the first 6000 bytes of a plain text file, or null. `present`: the file
is on disk now. `media`: `'image'`, `'video'` or null, read from the real file, and the only items
`office://item/<id>` serves. `openable`: `desk('openItem')` will open it. `link`: `ref` is an http(s) address.

**`inbox()`** returns `{ approvals, guards, reviews, proposals, unread, cut }`: every waiting card in the office, then
`unread: [{ id, fromId, from, kind, body, createdAt }]` (`body` cut to 600) and `cut: [{ id, name, title, project }]`.

**`archivePage()`** returns `{ employees, projects }`. `employees`, newest departure first, is the whole stored
employee record (`id, projectId, name, title, description, vendor, model, effort, managerId, profile, permission,
vaultWrite, status, statusNote, sessionId, sessionTurns, dailyCallBudget, failStreak, directLines, tier, cwd,
forkFrom, archivedAt, allow, officeCode, createdAt`) plus `project` (name), `reportedTo` (name, `'you'` for the
owner), `turns`, `lastActiveAt`, `lastWords` (text of its last turn that said anything, or null) and `projectEnded`.
When a tidy-up let it go, `statusNote` says who decided and why (`Let go in a tidy-up by <name>: <why>. ...`).
`projects` are the concluded ones: `{ id, name, folder, extraFolders, brief, dailyCallBudget, headcountCap, status,
concludedAt, createdAt }`.

**`steps(runId)`** returns `LiveEntry[]` (at most 400): what a finished turn did. Empty when nothing was recorded.

### 3.2 Sending and deciding

| Method | Arguments | Returns | Notes and refusals |
|---|---|---|---|
| `send` | `employeeId`, `text`, `files?: string[]` | the message id | `text` 1 to 200,000 characters and at most 200,000 bytes (`That is too long for one message ...`). Up to 20 `files`, each an absolute path that exists (`That file is not there: ...`). Refused for an archived employee. |
| `withdraw` | `messageId` | `true` | Takes back a message of the owner's still `queued`. Refuses one being read (`... Stop the turn instead.`) or already read. |
| `markRead` | `employeeId` | `true` | Marks its answers to the owner as read. No event follows. |
| `markAllRead` | none | `true` | The same for everyone. No event follows. |
| `decide` | `approvalId`, `'allow'` or `'deny'`, `{ note?, always?, read? }` | `{ id, state }` | See below. |
| `guard` | `guardId`, `'allow'` or `'stop'` | the Guard record | See below. Can come back still `open`. |
| `verdict` | `reviewId`, `'approved'`, `'approved_with_notes'` or `'rejected'`, `comment?` | the Review record | `comment` is cut to 4000. Refuses `Not a verdict.`, one already decided, one that is with another reviewer. |
| `proposal` | `proposalId`, `'hire'` or `'dismiss'`, `over?` | `true` for dismiss; `{ id, name }` of the new employee for hire | See below. |

`decide`: `state` comes back `'allowed'`, `'denied'`, or unchanged when the request was no longer open (no error then;
it can also be `'expired'`). An `allow` is refused with `That request only just came up. Read it first, then answer.`
until 2000 ms after the request first reached the window (by an event, or by `chat`/`inbox` returning it), and with
`That is a long request. Read it to the end first, then answer.` when `long` and `read` is not `true`. `always: true`
also lets that employee use the tool from then on; refused when `canAlways` is false. `note` is kept as one line of 400.

`guard`, by `kind`:

| `kind` | `allow` | `stop` |
|---|---|---|
| `round_cap`, `chain_limit`, `pair_rate` | Lets the held mail through (two more rounds, or a further chain). | Stops the task: held mail is dropped. |
| `budget` | Ten more turns today. | An employee's own limit: it is paused. A project's or program's: held until tomorrow. |
| `failed_delivery` | The failed mail is queued again. | It is dropped. |
| `blocked` | Resumes the employee. | Leaves it paused. |
| any other | Only marks the guard resolved. | The same. |

`proposal` with `'hire'`: `over` may hold `vendor`, `model`, `effort`, `permission`, `name`, `title`, `job`, `brief`
(the hand-off, sent as the first message), `files` (which of the proposal's files go along) and `raise`. A permission
above `caps[vendor].most` is refused unless `raise: true`, and with a raise no file goes along unless listed in
`files`. Also refused: an action that is neither word, a suggestion answered already, one whose suggester has left.

### 3.3 Employees

Checks shared by the methods below. `vendor` must be `'claude'` or `'codex'`. `model` must look like a model name
(letters, digits, `. _ : [ ] -`, at most 80). `effort` is `low`, `medium`, `high` or `xhigh`. `permission` must be one
the program has (`settings().vendors[].levels`). An empty or missing `model`, `effort` or `permission` means the
office's default (on a hire) or no change (on `set`). A name: at most 24 letters, digits, `-` or `_`, starting with a
letter; not `user`, `owner`, `office`, `you` or `me`; free in its project (a worker) or in the whole company (others).

| Method | Arguments | Returns | Notes and refusals |
|---|---|---|---|
| `hire` | `spec` | `{ id, name }` | See below. |
| `orchestrator` | `{ name, vendor?, model?, effort?, permission? }` | `{ id, name }` | `vendor` defaults to `claude`. Refused when there is one already. Managers who reported to the owner report to it from then on. |
| `set` | `employeeId`, `{ model?, effort?, permission?, title? }` | `{ model, effort, permission, title }` | `title` must not be blank; kept as one line of 120. |
| `rename` | `employeeId`, `name` | the new name (a string) | Refused for someone archived or in the middle of a turn, and for a name that is taken or not allowed. |
| `move` | `employeeId`, `managerId` or `null` | `true` | `null` or `''` = straight under the owner. Workers only; the manager must be current, in the same project, and not below it. |
| `archive` | `employeeId` | `true` | Lets a worker go. Refused for the orchestrator, for a manager (`Conclude the project ...`), and while its chat is in a terminal. Its reports move up one level; mail still queued for it is dropped. |
| `restore` | `employeeId` | `{ id, name, was }` | `name` differs from `was` when someone took the name meanwhile. Restoring a manager reopens its project; a worker of a concluded project is refused until then. A Codex employee who would come back able to change a folder shared since (it overlaps where they work, and they have no vault right) comes back `read_only`, with a `statusNote` saying why. `hire` and `update` refuse the same position. |
| `keep` | `employeeId`, `on: boolean`, `note?` | `{ keep, keepNote }` | Marks a chat to stay whatever a tidy-up says, or takes the mark away. Not for someone archived. `note` is kept as one line of 200; without one it reads `Kept by you.` |
| `rest` | `employeeId`, `asleep: boolean` | `{ asleepAt }` | Puts an idle worker to sleep, or wakes it. Refused for a manager or the orchestrator (`... does not sleep`), for a worker with people under it, for someone mid-turn, with mail waiting, or with its chat in a terminal. |
| `sortNow` | none | `{ asked: string[], chats: number }` | Asks whoever sorts (the orchestrator; without one, each project's manager for its own) to say now which sleeping chats stay and which are archived. It arrives as the office's own mail and starts their turn. Refuses `No chat has slept long enough to be sorted yet (N days unused).` and `There is nobody to sort them ...`. |
| `stop` | `employeeId` | `true` | Cuts its turn now and pauses it; its mail goes back in the queue. Does nothing while its chat is in a terminal. |
| `pause` | `employeeId` | `true` | Idle: paused at once. Mid-turn: paused when the turn ends (`statusNote` starts `Pauses when`). Does nothing while its chat is in a terminal. |
| `resume` | `employeeId` | `true` | Back to `idle` from `paused`, `interrupted` or `blocked`. Refused while its chat is in a terminal. |
| `stopAll` | none | `true` | Cuts every running turn; nothing starts until `resumeAll`. `status().stopped` becomes true. |
| `resumeAll` | none | `true` | Lifts `stopAll` and resumes everyone who is `interrupted`. Those paused one by one stay paused. |
| `remoteEnd` | `employeeId` | `true` | Asks a chat that is open in a terminal to come back; `remote.ending` is true until it has. Does nothing when it is not out. |

`hire` spec: `name` and `vendor` are required. `under` (an employee id) puts the hire below that employee, in its
project; without it, `projectId` says where, and the hire reports to that project's manager (to the owner if it has
none). Refused with `Say where the new employee joins.` when neither resolves, or `under` is archived. Optional:
`title` (default `Employee`), `job` (its description, at most 4000), `model`, `effort`, `permission`, `vaultWrite`
(only `true` counts), `first` (a first message, at most 200,000 bytes; longer refuses the hire) and `asManager`: honoured only without `under` and
only when the project has no manager; the hire is then the project's manager.

### 3.4 Projects

| Method | Arguments | Returns | Notes and refusals |
|---|---|---|---|
| `newProject` | `spec` | `{ projectId, managerId, folder }` | See below. Always makes the project's manager with it. |
| `setProject` | `projectId`, `{ name?, brief? }` | `{ id, name, brief }` | Refused for a blank or taken name. The folder cannot be changed. |
| `conclude` | `projectId` | `true` | Everyone on it moves to the archive and running turns are cut. Refused for the orchestrator's project. |
| `reopen` | `projectId` | `{ id, name }` | Its manager comes back with it; workers are restored one by one. |

`newProject` spec: `name` is required (at most 80, kept as one line of 60; refused with `There is already a project
called ...`, concluded ones included). Optional: `folder` (absolute, or starting `~/`; empty = a new folder under
`<home>/teams/`), `createFolder`, `brief` (at most 4000), `manager` (its name; empty = made from the project name, ending
`-pm`), `vendor` (default `claude`), `model`, `effort`, `permission` (for the manager), `categoryId` (the category it is
made in; left out or `null` = none; refused with `No such category.`) and `shareVault` (anything but `false` gives the
project its vault to read: its category's own folder when the category has one, else the folders in `settings().vault`). A `folder` that does not exist is refused with
`That folder is not there yet: <folder>` unless `createFolder: true`; the current window matches the start of that
sentence to offer a second press. Also refused: a folder whose parent is missing, one another project works in, one
that cannot be written to, the office's own folders, and a manager name that is taken or not allowed.

### 3.5 Settings and connections

**`settings()`** returns:

```
{ home, defaultPermission,
  defaultModels:    { claude: { model, effort }, codex: { model, effort } },
  maxConcurrent:    { claude, codex },            turns running at once, per program
  vendorDailyCalls: { claude, codex },            turns a day, 0 = no limit
  turnMinutes, quietMinutes, vaultRoundDays,      longest turn; cut a silent turn after (0 = never); vault round (0 = never)
  sleepAfterDays, sortAfterDays, keepRawDays,     an unused chat sleeps after; a sleeping one is sorted after; a turn's raw output is kept for (each 0 = never)
  vendors:   [ { vendor, models: string[], levels: Permission[] } ],
  efforts:   [ 'low', 'medium', 'high', 'xhigh' ],     permissions: [ 'read_only', 'edit', 'edit_run', 'bypass' ],
  ranges:    { maxConcurrent: [1, 8], vendorDailyCalls: [0, 100000], turnMinutes: [5, 1440], quietMinutes: [0, 720], vaultRoundDays: [0, 365],
               sleepAfterDays: [0, 3650], sortAfterDays: [0, 3650], keepRawDays: [0, 3650] },
  templates: [ { key, title, job, model, permission, vaultWrite } ],     ready-made jobs; model and permission can be null
  projects:  [ { id, name, categoryId } ],        active projects
  categoryTemplates: [ { key, name, about, categories: [ { name, purpose, persona } ] } ],     ready-made sets (section 3.6)
  hasOrchestrator, orchestrator,                  boolean; { id, name } or null
  vault: string[],                                folders a new project is given to read: what the orchestrator's project shares.
                                                  Chosen with `desk('chooseVault')`, never by a call
  anyShared }                                     whether any active project shares a folder
```

**`setSettings(patch)`** returns `settings()` again. `patch` may hold `defaultModels` (per vendor, `model` and/or
`effort`), `defaultPermission`, `maxConcurrent` and `vendorDailyCalls` (per vendor), `turnMinutes`, `quietMinutes`,
`vaultRoundDays`, `sleepAfterDays`, `sortAfterDays`, `keepRawDays`. Numbers may be sent as numbers or as strings of digits. Refuses `<Field> must be a whole number from
<min> to <max>.`, a silent-turn time longer than the longest turn, `Nothing to change.`, and a `config.json` that is
not valid JSON. Takes effect from the next turn.

**`connections()`** returns three rows, for `claude`, `codex` and `antigravity`:
`{ key, name, maker, program, hireable, found, version, signedIn, detail, office }`. `found`: the program is installed.
`signedIn`: true, false, or null when it could not be read. `detail` is a sentence to show. `hireable` is false for
`antigravity`. `office` is `{ state, detail, checkedAt, planUse, until }` (the office's own last test) or null.

**`programs()`** returns `{ claude: boolean, codex: boolean }`: whether each is installed. Kept for a minute.

**`capabilities()`** returns `{ claude: { connectors, plugins, skills }, codex: { connectors }, why: { claude, codex } }`.
`claude.connectors`: `[{ name, from, state }]`, `from` being `'plugin'`, `'claude.ai'` or `'yours'` and `state` `'ok'`,
`'sign-in'` or `'off'`. `claude.plugins`: `[{ name, on }]`. `claude.skills`: `string[]`. `codex.connectors`:
`[{ name }]`. A list is null when it could not be read; `why` always holds one sentence per program, meant for that case.

**`selfTest()`** returns `{ claude: T, codex: T }` with `T = { ok, version, state, detail, plan? }`; `state` is `'ok'`,
`'signed_out'`, `'limited'`, `'broken'` or `'missing'`; `plan` is `{ utilization, resetsAt, status }`. It sends each
program one small real message, which counts against that plan, and updates `status().vendors`.

### 3.6 Categories

A category groups projects by the kind of work: a name, a purpose, a persona and a place in the owner's order. A
project sits in one category or in none. A new office has no categories, and nothing here applies until one is made.

**Category** (in `status().categories[]`, in order):

```
{ id, name, purpose, persona,
  position, home,               0-based place in the order; `home` is true for the first (where the window opens)
  vault,                        its own folder of notes, or null: its projects then read the office vault
  projects: string[],           ids of its active projects
  employees, working,           people in those projects (archived left out); how many are in a turn now
  callsToday,                   turns today in its projects
  tokensToday: { in, cached, out } }     summed as in `chat().stats`
```

`name`: one line of at most 40, unique whatever the capitals. `purpose`: one line of at most 200, a short label
(`Work`). `persona`: at most 2000 characters, how work is done there; line breaks are kept. At most 20 categories.

What a category does:

- **Persona.** Everyone in its projects is told the category's name, purpose and persona in their handbook. Claude
  reads the handbook on every turn, so a change holds from the next turn; a Codex conversation that is already running
  is sent the change as office mail. The orchestrator is told which managers sit in which category.
- **Mail.** Project managers are each other's peers inside one category only (those in no category, among themselves).
  Across categories mail goes through the orchestrator, or over a direct line the owner sets. Employees whose list of
  people to write to changes are told.
- **Vault.** A category may have a notes folder of its own (`vault`). Its projects read that folder in place of the
  office vault, and no project outside it is given the folder. This is what is given and told, not a lock: an employee
  with permissions bypassed can reach any folder on the Mac through a command.
- The project the orchestrator sits in stays in no category. A project made with `shareVault: false` reads no vault,
  wherever it is moved.

| Method | Arguments | Returns | Notes and refusals |
|---|---|---|---|
| `addCategory` | `{ name, purpose?, persona? }` | `{ id, name, purpose, persona, position, vault }` | Added last. Refuses `A category needs a name.`, `There is already a category called <name>.`, `A persona is at most 2000 characters ...`, `An office has at most 20 categories.` |
| `setCategory` | `categoryId`, `{ name?, purpose?, persona? }` | the same shape | Only what is named changes. Same refusals, and `No such category.` |
| `orderCategories` | `ids: string[]` | the ids, in the new order | Every category once; the first becomes home. Refuses `Name every category once, in the order you want.` |
| `categoryTemplate` | `key` | the categories made, same shape | Makes a ready-made set (`settings().categoryTemplates`) in an office that has none. Refuses `There is no such template.` and `There are categories already. A template is for an office that has none.` The one set today is `magi`: Melchior (Work, home), Balthasar (Passion projects and R&D), Casper (Everyday life). |

Moving a project, removing a category and giving a category a vault change what employees read, so they are `desk`
actions (section 4): `moveProject`, `removeCategory`, `chooseCategoryVault`, `dropCategoryVault`. Every change to a
category arrives as `changed` with `what: 'category'`; a moved project also as `what: 'project'`.

## 4. `desk` actions

All 17 keys of `DESK`. "Person" = in `NEEDS_A_PERSON`: refused in a driven test run, because it opens a system
dialog, the Finder, Terminal or another app (`setLoginItem` opens nothing but is on the list too).

| Action | Arguments | Returns | Person | Notes and refusals |
|---|---|---|---|---|
| `state` | none | `{ state, text, home }` | no | `state`: `'starting'`, `'ready'`, `'failed'` or `'closed'`. `text` says why it is not running. `home` is empty until ready. |
| `restart` | none | `true` | no | Starts the office process if it is not running. Progress comes as `office` events. |
| `about` | none | `{ pages, version, built, source, commit, home }` | no | `pages` is `PAGES_VERSION`. `built`: this is the installed app. `source`, `commit`: where it was built from, or empty. |
| `loginItem` | none | `{ can, on }` | no | `can` is false unless this is the installed app. |
| `setLoginItem` | `on: boolean` | `true` | yes | Only `true` turns it on. Refused unless `can`. |
| `copy` | `text` | `true` | no | Text to the clipboard (first 2,000,000 characters). |
| `copyItem` | `itemId` | `true` | no | Copies the item's `text`, or else its `ref`. |
| `pickFiles` | none | `string[]` | yes | Open dialog, several files. Absolute paths, at most 20; empty when cancelled. |
| `pickFolder` | none | a path or `null` | yes | Folder dialog (a folder can be made in it). |
| `chooseVault` | none | `{ folder, projects: string[] }` or `null` | yes | Needs an orchestrator. The app opens the folder dialog, then asks the owner to confirm the real path, who will read it and who may write there. The page passes no path and cannot answer either dialog. The box also names everyone on `bypass`, whose commands nothing holds back. The vault replaces the old one in every open project that read it (what else such a project shares stays); with none before, every open project that shares nothing gets it. A concluded project that read the old one loses it and is not given the new one. Refuses a folder inside the office's data folder, the folder that is the vault already, and a folder that overlaps where a Codex employee works under its sandbox without the vault right (that sandbox cannot close a folder inside the one it opens; the message names them). A concluded project named in the box keeps neither the old folder nor the new one. `null` when the owner backs out. Refuses a folder the office may not share (its own data or program, a folder above them). |
| `dropVault` | none | `{ folder: null, projects: string[] }` or `null` | yes | Stops sharing the vault, after the owner confirms. Nothing in the folder is changed. Refuses `No vault is shared.` |
| `moveProject` | `projectId`, `categoryId` or `null` | `{ project, category }` (names; `category` null for none) or `null` | when reads change | Puts a project in a category, or in none. When that changes which notes folder its employees read, the owner is asked first, with the folders, who may write there and who works bypassed; otherwise it is done at once. `null` when cancelled. Refuses `<project> is where the orchestrator sits; it stays above the categories.`, `<project> has concluded. Reopen it first.`, `<project> keeps its work in a folder that overlaps <folder>, the notes folder of <category>. It stays in <category> while those are its notes.`, and a folder that would lie open to a Codex sandbox (see `chooseVault`). Leaving a category with notes of its own, the project also stops sharing any folder that overlaps them (listed in the box). |
| `removeCategory` | `categoryId` | `{ name, projects: string[] }` or `null` | yes | After the owner confirms. Its projects stay, in no category; where the category had its own vault they read the office vault in its place. Concluded projects lose the category's folder and are given none. |
| `chooseCategoryVault` | `categoryId` | `{ folder, projects: string[] }` or `null` | yes | The folder dialog, then a confirmation that names the category's projects, what the folder replaces, who may write there, who works bypassed, any concluded project outside the category that stops sharing a folder overlapping this one, and, when the category leaves notes of its own, what else its projects stop sharing of them and who goes on working inside them. Refuses a folder that is, lies inside or holds the office vault, another category's vault, or anything a project outside the category works in or reads (the refusal names the project); also the office's data folder, and a folder a Codex sandbox could not be kept out of. |
| `dropCategoryVault` | `categoryId` | `{ folder: null, projects: string[] }` or `null` | yes | After the owner confirms: the category's projects read the office vault again. Nothing in the folder is changed. Refuses `<name> has no notes folder of its own.` |
| `revealItem` | `itemId` | `true` | yes | Shows the file in the Finder. Refuses `That file is not on disk any more.` |
| `openItem` | `itemId` | `true` | yes | A link opens in the browser. A file is opened as a read-only copy in its usual app, only when `openable`. Refuses a missing, moved or too large file. |
| `openFolder` | `projectId` | `true` | yes | Shows the project's folder in the Finder. |
| `openHome` | none | `true` | yes | Opens the data folder in the Finder. |
| `packChat` | `employeeId`, `suggestedName?` | `{ name, bytes, turns, record, lost }` or `null` | yes | Save dialog (`.magi`), then shows the file in the Finder. `null` when cancelled. `record`: the program's own conversation record is inside. `lost`: there was a conversation but its record is gone, so the file holds what was said only. Refused in the middle of a turn. |
| `unpackChat` | `projectId` | `{ id, name }` or `null` | yes | Open dialog, then a confirmation box. `null` when cancelled. The chat joins the project as a new employee; a `changed` event follows. |
| `connect` | `'claude'`, `'codex'` or `'antigravity'` | `true` | yes | Opens Terminal with that program's own sign-in. |
| `remote` | `employeeId`, `'remote'` or `'terminal'` | `true` | yes | Hands the chat to a Terminal window (`'remote'`: with Claude's Remote Control; any value but `'terminal'` means `'remote'`). The employee is paused with `remote` set until `remoteEnd` or the terminal closes. Refused when archived, mid-turn, already out, `'remote'` on Codex, or with no turn here yet (Codex, or a carried-over chat). |

`copyItem`, `revealItem`, `openItem`, `openFolder`, `packChat`, `unpackChat` and `remote` ask the office first, and
`openHome` needs the data folder it reported, so these are also refused with `The office is not running.`

## 5. Events

Everything arrives on one channel and is told apart by `type`. Events are sent only to a window that exists and
nothing is replayed: a window that opens later reads `desk('state')`, `status()` and `chat().live`.

| `type` | Fields | When | What the window does |
|---|---|---|---|
| `office` | `state, text, home` | The office process starts, is ready, fails or closes (main process). Same shape as `desk('state')`. | On becoming `ready`: load everything again. Otherwise show the state, with `desk('restart')` as the way back. |
| `menu` | `what` | A menu item or its shortcut (main process). `what`: `settings`, `inbox`, `graph`, `archive`, `close-tab`, `toggle-left`, `toggle-dock`. | Open that page, close the tab, or fold a panel. |
| `run.start` | `employeeId, runId, startedAt` | A turn begins. | Start an empty live log for that employee; read `status` again. |
| `live` | `employeeId, runId, index, entry` | A turn says or does something. `entry` is a LiveEntry and `index` its place in the log; a step is sent again at the same `index` when it ends (`done: true`, `ok` set). | `log[index] = entry`, if `runId` is the turn it knows. No request needed. |
| `run.end` | `employeeId, runId` | A turn ends. Always followed by `changed` with `what: 'run'`. | Drop the live log. |
| `changed` | `what, ids` | Something in the records changed. `ids` are the employee ids it concerns; can be empty. | Read `status` again; read `chat(id)` again for each id on screen; read `inbox`/`archivePage` again if shown. |
| `trouble` | `text` | Something went wrong in the office outside any request. | Show `text` as an error note. |

No `live` event is sent once a turn's log has passed 400 entries. Values of `changed.what`:

| `what` | `ids` | Cause |
|---|---|---|
| `run` | the employee | A turn ended. |
| `message` | sender and recipient (can include `'user'` and `'office'`) | Mail was written, or taken back. |
| `approval` | the employee | A permission request was opened, answered or expired. |
| `guard` | the employee, or none | The office is holding something, or a hold was answered. |
| `review` | requester and reviewer | A review was asked for, or answered by an employee. The owner's own `verdict` arrives as `message`. |
| `proposal` | the suggester | A suggestion to hire was made or answered. |
| `item` | the employee | It showed something. |
| `employee` | the employee, or none | Hired, changed, paused, resumed, archived, restored, unpacked, back from a terminal. |
| `project` | none | A project was made, changed, moved to another category, concluded or reopened. |
| `category` | none | A category was made, changed, reordered or removed, or its vault was. |
| `office` | none | `stopAll` or `resumeAll`. Not the same as the event of type `office`. |
| `config` | none | Settings were saved. |
| `vendor` | none | A program's state changed (a self-test, a limit, a sign-in). |
| `outside` | none | Another program (a terminal command) changed the records. |

Any other engine event is passed on under its own name, with no ids: treat an unknown `what` as "read again".

## 6. The `office:` URL scheme

| URL | Serves |
|---|---|
| `office://app/<path>` | The window's own files (`/` is `index.html`): from `app/ui/dist/` for the new window, from `app/renderer/` for the first one (see 7.1). Only `.html`, `.js`, `.css`, `.svg`, `.png`, `.webp`, `.json` and `.woff2`; any other ending, or a missing file, is 404. There is no fallback to `index.html`. Sent with `cache-control: no-store` and the CSP below. |
| `office://item/<itemId>` | The bytes of a picture or clip an employee has shown: only items whose `media` is not null (`.png .jpg .jpeg .gif .webp .avif .bmp`, `.mp4 .m4v .mov .webm`). Answers `Range` requests (206, 416), so `<video>` can seek. 404 when the item is unknown, not media, moved or replaced, or the office is not running. |

Every other `office:` host is 404. The CSP, sent as a header (and, without `frame-ancestors`, in `index.html`):

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' office:; media-src office:; connect-src 'none';
base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

So: scripts and stylesheets only as files from `office://app` (no inline script, no `<style>` element, no `eval`; the
current window sets styles from script, on `el.style`); no `fetch`, XHR or WebSocket; no fonts and no workers
(`default-src 'none'`); images only from `office://app` (`.svg`) and `office://item`. Besides the CSP, every request
that is not `office:`, `devtools:`, `chrome-devtools:`, `blob:` or `data:` is cancelled, navigating away and opening
windows are blocked, and permission requests (camera and the like) are denied.

## 7. How the current window uses it

### 7.1 Two windows

`app/main.cjs` serves one of two sets of pages over the same bridge, the same CSP and the same `PAGES_VERSION`:

- **`ui`** (the default): `app/ui/`, React + TypeScript + Tailwind + shadcn/ui on Base UI, state in one zustand store
  (`app/ui/src/store.ts`), built by Vite into `app/ui/dist/` (`npm run ui:build`; `npm run build:mac` does it too).
  The build is plain files with relative addresses and nothing inlined. Base UI is wrapped in
  `<CSPProvider disableStyleElements>` so it adds no `<style>` element. Elements carry `data-test` names, which the
  walk-through test and the drive tool use.
- **`classic`**: `app/renderer/`, the first window, described in the rest of this section. Kept as a way back.

Which one opens: `MAGI_WINDOW` (`ui` or `classic`) if set, else the owner's choice in View > Use the Classic Window
(kept in the app's own `prefs.json`), else `ui`; and `classic` whenever `app/ui/dist/index.html` is missing. Changing
it reloads the page only. Both keep their tabs, panel widths and drafts under the same `localStorage` keys
(`magi.window.v1`, `magi.drafts.v1`), so they carry over. Both expose the same `window.__office` test hook; the new
one adds `set`, `setPanel` and `setDockTab`, because its state cannot be changed by writing to `__office.S`.

### 7.2 The first window

Start-up (`app/renderer/app.js`):

1. `desk('about')`, and the `PAGES_VERSION` check of section 1. On a mismatch nothing below happens.
2. Tabs, panel widths and unsent drafts come back from `localStorage`; `on(...)` is registered once, at load.
3. `desk('state')`. If `ready`: `call('status')`, then `call('chat', id)` for the active chat tab, `call('inbox')` if
   the inbox tab is open and `call('archivePage')` if the archive tab is open. Remembered chat tabs of employees that
   `status` no longer lists are dropped. The same runs again whenever an `office` event turns `ready`.

Timers: `status` is read again every 30 s. A 1 s timer only redraws "Working for ..." and asks for nothing. Reads are
debounced: `status` by 80 ms, `chat(id)` by 60 ms per id. Nothing else polls; the rest is driven by events:

| Event | Calls made |
|---|---|
| `office` | Becoming `ready`: the start-up reads above. Otherwise none. |
| `run.start` | `status`. |
| `live`, `run.end` | None. |
| `changed` | `status`; `chat(id)` for each id in `ids` with an open tab or shown in the side panel; `inbox` and `archivePage` if those tabs are open. For `what` `outside` or `project`: also the active chat, and the cached `settings` is dropped. |
| `trouble`, `menu` | None. |

Other habits worth keeping:

- `markRead(id)` is called when a chat is the active tab, the window has focus, and that employee has `unread > 0`
  (or `waiting` above the cards on screen); `status` is then read again, since no event follows.
- `settings()` is read once and kept until something changes it (`setSettings`, a project or orchestrator change, a
  `changed` of `outside`/`project`). `programs()` is asked each time a hire form opens, `connections()` when the
  settings page opens, `selfTest()` and `capabilities()` only on a press.
- A permission card keeps "Allow" off until the request has been on screen for 2000 ms without a break (and for
  `waitMs`) and its end has been scrolled into view; it then sends `read: true`. The office checks both again.
- After most of its own changes (`archive`, `restore`, `hire`, `newProject`, ...) it also reads `status` itself.
- `window.__office` (`{ S, act, call, openTab, closeTab, togglePanel }`) is a hook the picture-taking test run
  (`app/test/shots.ts`) drives the page through. It is not part of the bridge.

## 8. Rough edges in the current code

- `archivePage().employees[]` carries the whole stored record of each employee. Use the fields this file names; the
  rest (`sessionId`, `cwd`, `allow`, `forkFrom` ...) may be dropped from the answer later.
- The window depends on the wording of four texts: the `newProject` refusal starting `That folder is not there yet`;
  an office `text` (`desk('state')` or the `office` event) containing `already running`, meaning another process
  runs the turns; a `statusNote` starting `Pauses when`; a message `note` starting `Not delivered:`.
- The owner is `'owner'` in `EmployeeRow.manager` and `Proposal.reportsTo`, and `'you'` in chat entries and `reportedTo`.
- `PAGES_VERSION` is written in two files and has to be raised in both.
- Never used by the current window, so least exercised: `desk('copy')`, and the fields `Approval.long`,
  `chat().chain`, `settings().hasOrchestrator`, `totals.working`, `totals.blocked`, `totals.callsToday`, and of an
  employee row `profile`, `callsToday`, `lastRunAt`, `lastRunStatus`, `live`.

## 9. Stability

- Methods and fields listed here are not removed or renamed without a note in this file and a bump of `PAGES_VERSION`.
- New fields may be added at any time, so the window must ignore fields it does not know.
- The window may not ask for anything outside this list.

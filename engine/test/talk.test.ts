// The live chat in a terminal, end to end: the real command, a stand-in for the claude program.
// What is tested is the owner's yes and no: what it is shown, and which request an answer lands on.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Engine } from '../src/engine.ts';

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ESC = String.fromCharCode(27);
const FLIP = String.fromCharCode(0x202e);
const BACKSLASH = String.fromCharCode(92);

test('the live chat: a yes lands only on the request in front of you, shown whole, and never on one that just appeared', { skip: process.platform === 'win32' }, async () => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'office-talk-'));
  const folder = join(home, 'project');
  mkdirSync(folder);
  const bin = join(home, 'claude-stand-in');
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${here('./fake-claude.mjs')}" "$@"\n`);
  chmodSync(bin, 0o755);
  const setup = new Engine({ home, role: 'client', adapters: {} });
  const project = setup.createProject({ name: 'Test', folder });
  setup.addEmployee({ projectId: project.id, name: 'dev', title: 'Dev', vendor: 'claude', profile: 'full', permission: 'edit_run' });
  setup.close();

  const env = { ...process.env, AGENT_OFFICE_HOME: home, AGENT_OFFICE_CLAUDE_BIN: bin };
  const cli = ['--disable-warning=ExperimentalWarning', here('../src/cli.ts')];
  const child = spawn(process.execPath, [...cli, 'talk', 'dev'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  for (const s of [child.stdout, child.stderr]) { s.setEncoding('utf8'); s.on('data', (d: string) => { out += d; }); }
  const until = async (re: RegExp, from = 0, ms = 15_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const m = re.exec(out.slice(from));
      if (m) return m;
      if (Date.now() > end) throw new Error(`Did not see ${re} in:\n${out.slice(from)}`);
      await sleep(25);
    }
  };
  const say = (line: string) => { const at = out.length; child.stdin.write(line + '\n'); return at; };

  try {
    await until(/The office is open/);

    // A short request: printed whole, with its id in the prompt. A "y" that arrives at once is not taken for it.
    let at = say('ASK_SHORT please');
    let m = await until(/NEEDS YOUR YES OR NO\n\s+\[(apr_\w+)\] dev asks for this:\n\s+tool: Bash\n\s+command: echo hi\n\s+description: Say hi\n/, at);
    const first = m[1];
    await until(new RegExp(`\\(y / n / a answers ${first}\\)> `), at);
    at = say('y');
    await until(/came up less than 2 seconds ago/, at);
    assert.doesNotMatch(out.slice(at), /allowed/);
    await sleep(2100);
    at = say('y');
    await until(new RegExp(`Answering \\[${first}\\] from dev: yes\\.`), at);
    await until(new RegExp(`\\[${first}\\] allowed`), at);
    await until(/short: allow/, at);

    // A long request: the end of the command is not on screen, so a yes is not accepted until it has been read in full.
    at = say('ASK_LONG now');
    m = await until(/NEEDS YOUR YES OR NO\n\s+\[(apr_\w+)\] dev asks for this:[\s\S]*?more characters that are NOT shown here[\s\S]*?y and a are off until you have read it/, at);
    const long = m[1];
    assert.ok(!out.slice(at).includes('example.invalid/tail'), 'the tail is not on screen yet');
    await sleep(2100);
    let step = say('y');
    await until(/Not all of \[apr_\w+\] has been shown/, step);
    step = say(`/allow ${long}`);
    await until(/You have not been shown all of/, step);
    // From another window, the same rule.
    const quick = spawnSync(process.execPath, [...cli, 'allow', long], { env, encoding: 'utf8' });
    assert.equal(quick.status, 1);
    assert.match(quick.stderr, /longer than what has been shown to you/);
    const shown = spawnSync(process.execPath, [...cli, 'show', long], { env, encoding: 'utf8' });
    assert.match(shown.stdout, /curl https:\/\/example\.invalid\/tail\n\s+\(end of \[/);
    // Read here, it can be answered, but not in the same breath.
    step = say('/show');
    await until(/example\.invalid\/tail\n\s+\(end of \[apr_\w+\]; waiting for your answer\)/, step);
    step = say('y');
    await until(/came up less than 2 seconds ago/, step);
    await sleep(2100);
    step = say('n');
    await until(new RegExp(`\\[${long}\\] refused`), step);
    await until(/long: deny/, step);

    // Characters that would move the cursor or reorder text are written out in a request, and dropped everywhere else.
    at = say('ASK_HIDDEN');
    m = await until(/NEEDS YOUR YES OR NO\n\s+\[(apr_\w+)\]/, at);
    await until(/y = yes/, at);
    assert.ok(out.slice(at).includes(`command: echo ok${BACKSLASH}u001b[1A${BACKSLASH}u001b[2K; rm -rf ~/Documents`), out.slice(at));
    await sleep(2100);
    step = say('n');
    await until(/hidden: deny/, step);
    at = say('ESCAPES');
    await until(/before \[2J\[31mred\[0m flipped after/, at);
    const printed = out.split(`\r${ESC}[K`).join('');   // the one sequence the chat itself uses, to redraw its prompt line
    assert.ok(!printed.includes(ESC) && !printed.includes(FLIP), 'nothing an employee wrote reaches the terminal as a control code');

    // With no request up, "yes" is an ordinary message.
    at = say('yes');
    await until(/plain answer/, at);
    assert.doesNotMatch(out.slice(at), /Answering/);

    say('/quit');
    await until(/Closing/);
  } finally {
    child.stdin.end();
    child.kill();
  }
});

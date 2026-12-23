import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectTails } from '../src/diagnostics.js';
import { apply } from '../src/plugin.js';
import { localRequest } from '../src/settings.js';

test('projects only approved fields and excludes raw log payload', () => {
  const raw = [
    '2026-12-22 11:22:33,123 ERROR - request req_123',
    'Traceback (most recent call last):',
    '  File "/srv/secret-release/app/services/demo.py", line 123, in hiddenFunction',
    '    import_password("private-value")',
    "FileNotFoundError: [Errno 2] No such file or directory: 'ffprobe'",
    'Authorization: Bearer fake-secret',
    'ArbitraryPasswordError: key=secret',
    '2026-12-22 11:26:00,000 INFO - sentinel'
  ].join('\n');
  assert.deepEqual(projectTails([{ group: 'error', text: raw }], 'req_123'), [{
    time: '2026-12-22 11:22:33', level: 'ERROR', group: 'error',
    frames: [{ path: 'apps/api/app/services/demo.py', line: 123 }],
    exceptions: ['FileNotFoundError'], signals: ['ffprobe_missing']
  }]);
  assert.deepEqual(projectTails([{ group: 'error', text: raw }], 'missing-request'), []);
});

test('native bundle exposes only two diagnostic tools and rejects invalid revision', async () => {
  const tools = [];
  apply({ tools: { register: tool => tools.push(tool) } });
  assert.deepEqual(tools.map(tool => tool.name), ['scenespine_ssh_check', 'scenespine_recent_errors']);
  const entry = tools[1];
  const result = JSON.parse(await entry.execute({ commit: '--help' }, { signal: new AbortController().signal }));
  assert.match(result.error, /SHA/);
});

test('settings accept only unproxied loopback requests from the Harness origin', () => {
  const request = headers => new Request('http://dsh.internal/api/scenespine-ops/settings', {
    method: 'POST', headers: {
      host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080',
      'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers
    }
  });
  assert.equal(localRequest(request()), true);
  assert.equal(localRequest(request({ origin: 'https://other.example' })), false);
  assert.equal(localRequest(request({ 'x-forwarded-host': 'other.example' })), false);
  assert.equal(localRequest(request({ host: '10.0.0.1:3080' })), false);
});

test('input commands use the native registry and do not record filters as input', async () => {
  const commands = [];
  apply({
    tools: { register() {} },
    inject([service], run) {
      if (service !== 'commands') return;
      run({ commands: { register: command => commands.push(command) }, effect: mount => mount() });
    }
  });
  assert.deepEqual(commands.map(command => command.name), ['scenespine-check', 'scenespine-errors']);
  assert.equal(commands[1].recordInput, false);
  const result = await commands[1].handler({ rawInput: 'x'.repeat(121), signal: new AbortController().signal });
  assert.equal(result.kind, 'error');
});

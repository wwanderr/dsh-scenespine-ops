import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectTails } from '../src/diagnostics.js';
import { apply } from '../src/plugin.js';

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

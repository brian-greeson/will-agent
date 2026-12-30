import { spawn, spawnSync } from 'node:child_process';
import { accessSync, closeSync, constants, lstatSync, openSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { homedir } from 'node:os';

export const bundledRuntime = join(import.meta.dirname,'gemma/.runtime/llama-b13793');
export const runtimeRoot = join(homedir(),'.local/lib/llama.cpp');

// Pin the binary and its shared libraries to the same build for this launch.
// Keep the bundled fallback until the first successful migration.
export function runtimeDirectory(override=process.env.LLAMA_CPP_HOME,root=runtimeRoot,bundle=bundledRuntime) {
  const current=join(root,'current');
  const selected=override || (lstatSync(current,{throwIfNoEntry:false}) ? current : bundle);
  if (!isAbsolute(selected)) throw Error('LLAMA_CPP_HOME must be an absolute path.');
  const runtime=realpathSync(selected);
  accessSync(join(runtime,'llama-server'),constants.X_OK);
  return runtime;
}

const data = '/models/gemma4-12b-abliterated';

function check(program, args, message, options = {}) {
  const result = spawnSync(program, args, options);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(message);
}

function checkPort(host, port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen({host, port}, () => probe.close(resolve));
  });
}

async function waitForServer(url, signal) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(2000)])
      });
      await response.body?.cancel();
      if (response.ok) return;
    } catch {
      signal.throwIfAborted();
    }
    await sleep(500, undefined, {signal});
  }
  throw new Error('Timed out loading Gemma.');
}

// Keep one lock across startup, inference and shutdown. flock receives
// a duplicate of the open file description, so its lock outlives the utility.
export async function withServer(model, runAgent) {
  const runtime=runtimeDirectory();
  const executable=join(runtime,'llama-server');
  const {hostname, port, origin} = new URL(model.baseUrl);
  if (hostname !== '127.0.0.1' || !port) throw new Error('Expected a local llama.cpp endpoint.');
  check('mountpoint', ['-q', '/models'], 'Model SSD is not mounted.');
  const oldMask = process.umask(0o077);
  const lock = openSync(join(data, 'run.lock'), 'a');
  const controller = new AbortController();
  const {signal} = controller;
  let server, closed, force, stopping = false;
  function stopServer() {
    if (stopping || !server?.pid || server.exitCode !== null || server.signalCode) return;
    stopping = true;
    server.kill('SIGTERM');
    force = setTimeout(() => server.kill('SIGKILL'), 5000);
  }
  function interrupt() {
    process.exitCode = 130;
    controller.abort();
    // Unblock in-flight HTTP requests even if the agent is still waiting for a turn.
    stopServer();
  }
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    check('flock', ['-n','3'], 'Gemma is already running.', {
      stdio: ['ignore','ignore','inherit',lock]
    });
    await checkPort(hostname, Number(port));
    const env = {...process.env,
      LD_LIBRARY_PATH: [runtime, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':')};
    // Keep the server's cache in memory and private prompts out of logs.
    for (const key of Object.keys(env)) if (key.startsWith('LLAMA_ARG_')) delete env[key];
    const result = spawnSync(executable, ['--list-devices'], {cwd:data, env, encoding:'utf8'});
    if (result.error) throw result.error;
    const devices = result.stdout + result.stderr;
    console.log(devices.trim());
    const device = devices.match(/(Vulkan\d+):.*(?:AMD|Radeon|NAVI22)/)?.[1];
    if (result.status !== 0 || !device) throw new Error('AMD Vulkan device unavailable.');
    signal.throwIfAborted();
    server = spawn(executable, [
        '-m', 'Gemma-4-12B-it-Abliterated-Q4_K_M.gguf', '--mmproj', 'mmproj-F16.gguf',
        '--no-ui','--log-disable','--cache-ram','0','--no-context-shift',
        '--device', device, '-ngl','99', '-c',String(model.contextWindow), '-np','1',
        '--host',hostname, '--port',port, '--alias',model.id, '--jinja','--reasoning','on','--reasoning-format','deepseek'
    ], {cwd:data, env, stdio:['ignore','ignore','ignore',lock]});
    server.once('error', error => controller.abort(error));
    closed = new Promise(resolve => server.once('close', code => {
      if (!stopping) controller.abort(new Error('llama-server stopped ('+code+').'));
      resolve();
    }));
    console.log('Loading Gemma on the GPU...');
    await waitForServer(origin+'/health', signal);
    const props = await fetch(origin+'/props', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
    });
    if (!props.ok) throw Error('Cannot verify llama.cpp context size.');
    const actual = (await props.json()).default_generation_settings?.n_ctx;
    if (actual !== model.contextWindow)
      throw Error('Expected '+model.contextWindow+' context tokens, got '+actual+'.');
    signal.throwIfAborted();
    await runAgent(signal);
    signal.throwIfAborted();
  } catch (error) {
    if (!signal.aborted) throw error;
    if (signal.reason?.name !== 'AbortError') throw signal.reason;
  } finally {
    stopServer();
    await closed;
    clearTimeout(force);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    closeSync(lock);
    process.umask(oldMask);
  }
}

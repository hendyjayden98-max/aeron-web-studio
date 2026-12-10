import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const PROJECT_ID = 'demo-paychase-local';
const HOST = '127.0.0.1';
const PORT = 8080;
const EMULATOR_VERSION = '1.22.0';
const EMULATOR_SIZE = 136707194;
const EMULATOR_SHA256 =
  '9b6498b7f62714d67f48f59b3818883cd682dbcd46b9f59511de81c97bb5166c';
const EMULATOR_URL =
  'https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.22.0.jar';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const JAR_PATH = join(
  homedir(),
  '.cache',
  'firebase',
  'emulators',
  `cloud-firestore-emulator-v${EMULATOR_VERSION}.jar`
);

function assertLocalConfiguration() {
  const config = JSON.parse(readFileSync(join(ROOT, 'firebase.json'), 'utf8'));
  if (
    config.firestore?.rules !== 'firestore.rules' ||
    config.emulators?.firestore?.host !== HOST ||
    config.emulators?.firestore?.port !== PORT ||
    config.emulators?.ui?.enabled !== false
  ) {
    throw new Error('Firebase emulator configuration is not the expected local-only setup.');
  }
}

async function fileSha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function isValidEmulatorJar() {
  try {
    const details = await stat(JAR_PATH);
    return details.size === EMULATOR_SIZE &&
      await fileSha256(JAR_PATH) === EMULATOR_SHA256;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function ensureEmulatorJar() {
  if (await isValidEmulatorJar()) return;

  const tempPath = `${JAR_PATH}.${process.pid}.part`;
  await rm(JAR_PATH, { force: true });
  await mkdir(dirname(JAR_PATH), { recursive: true });
  try {
    const response = await fetch(EMULATOR_URL);
    if (!response.ok || !response.body) {
      throw new Error(`Could not download Firestore Emulator (${response.status}).`);
    }
    await pipeline(
      Readable.fromWeb(response.body),
      createWriteStream(tempPath, { flags: 'w' })
    );
    const details = await stat(tempPath);
    if (
      details.size !== EMULATOR_SIZE ||
      await fileSha256(tempPath) !== EMULATOR_SHA256
    ) {
      throw new Error('Downloaded Firestore Emulator failed its pinned integrity check.');
    }
    await rename(tempPath, JAR_PATH);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

function getJavaPath() {
  const executable = process.platform === 'win32' ? 'java.exe' : 'java';
  return process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, 'bin', executable)
    : 'java';
}

function checkJava(javaPath) {
  const result = spawnSync(javaPath, ['-version'], { encoding: 'utf8' });
  if (result.error) {
    throw new Error(`Java 21 or later is required: ${result.error.message}`);
  }
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  const version = output.match(/version "(?:1\.)?(\d+)/);
  if (result.status !== 0 || !version || Number(version[1]) < 21) {
    throw new Error('Java 21 or later is required to run the Firestore Emulator.');
  }
}

function startEmulator(javaPath) {
  return spawn(javaPath, [
    '-jar',
    JAR_PATH,
    '--host',
    HOST,
    '--port',
    String(PORT),
    '--rules',
    join(ROOT, 'firestore.rules'),
    '--project_id',
    PROJECT_ID,
    '--single_project_mode',
    'true',
  ], {
    cwd: ROOT,
    stdio: 'inherit',
  });
}

function waitForExit(child) {
  return new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
}

async function waitUntilReady(child) {
  let lastError;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Firestore Emulator exited before becoming ready (${child.exitCode}).`);
    }
    try {
      const response = await fetch(`http://${HOST}:${PORT}`, {
        signal: AbortSignal.timeout(750),
      });
      await response.body?.cancel();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
    }
  }
  throw new Error(`Firestore Emulator did not become ready: ${lastError?.message || 'timeout'}`);
}

async function stopEmulator(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = waitForExit(child);
  child.kill();
  const timeout = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }, 5000);
  try {
    await exited;
  } finally {
    clearTimeout(timeout);
  }
}

async function runTests(javaPath) {
  const emulator = startEmulator(javaPath);
  try {
    await waitUntilReady(emulator);
    const tests = spawn(process.execPath, [
      '--test',
      join(ROOT, 'tests', 'emulator', 'firestore-security.emulator.js'),
    ], {
      cwd: ROOT,
      env: {
        ...process.env,
        FIRESTORE_EMULATOR_HOST: `${HOST}:${PORT}`,
        GCLOUD_PROJECT: PROJECT_ID,
      },
      stdio: 'inherit',
    });
    const result = await waitForExit(tests);
    process.exitCode = result.code ?? 1;
  } finally {
    await stopEmulator(emulator);
  }
}

async function runEmulator(javaPath) {
  const emulator = startEmulator(javaPath);
  const forwardSignal = (signal) => emulator.kill(signal);
  process.once('SIGINT', forwardSignal);
  process.once('SIGTERM', forwardSignal);
  try {
    const result = await waitForExit(emulator);
    process.exitCode = result.code ?? 1;
  } finally {
    process.removeListener('SIGINT', forwardSignal);
    process.removeListener('SIGTERM', forwardSignal);
  }
}

async function main() {
  const action = process.argv[2];
  if (!['test', 'start'].includes(action)) {
    throw new Error('Usage: node scripts/firestore-emulator.js <test|start>');
  }

  assertLocalConfiguration();
  const javaPath = getJavaPath();
  checkJava(javaPath);
  await ensureEmulatorJar();

  if (action === 'test') {
    await runTests(javaPath);
    return;
  }
  await runEmulator(javaPath);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

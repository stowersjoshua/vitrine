#!/usr/bin/env node
// Evaluate JavaScript in a running Vitrine main process that was started with
// `--inspect=127.0.0.1:<port>`. Test tooling for scripts/smoke-docker.sh: it lets the smoke
// test resize windows and read the live page without adding test hooks to Vitrine itself.
//
//   ELECTRON_RUN_AS_NODE=1 electron scripts/smoke-eval.mjs [--port 9229] '<expression>'
//
// The expression runs inside an async function in the main process with these in scope:
//   electron   require('electron')
//   win        the app's main window (the first live BrowserWindow that isn't DevTools)
//   page(js)   win.webContents.executeJavaScript(js), i.e. the page's main world
// It may return a promise. The (JSON) result is printed; errors exit 1.

const args = process.argv.slice(2);
let port = 9229;
if (args[0] === '--port') {
  port = Number(args[1]);
  args.splice(0, 2);
}
const expression = args.join(' ');
if (!expression) {
  process.stderr.write('usage: smoke-eval.mjs [--port N] <expression>\n');
  process.exit(2);
}

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const target = targets.find((t) => t.type === 'node') ?? targets[0];
if (!target) throw new Error('no inspector target');

const wrapped = `(async () => {
  const req = process.mainModule ? process.mainModule.require.bind(process.mainModule) : require;
  const electron = req('electron');
  const win = electron.BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && !w.webContents.getURL().startsWith('devtools:'));
  const page = (js) => win.webContents.executeJavaScript(js);
  return (${expression});
})()`;

const ws = new WebSocket(target.webSocketDebuggerUrl);
const result = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('inspector timed out')), 20_000);
  ws.onerror = () => reject(new Error('inspector connection failed'));
  ws.onopen = () => {
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: wrapped, awaitPromise: true, returnByValue: true } }));
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id !== 1) return;
    clearTimeout(timer);
    if (msg.error) reject(new Error(msg.error.message));
    else if (msg.result.exceptionDetails) {
      const d = msg.result.exceptionDetails;
      reject(new Error(d.exception?.description ?? d.text));
    } else resolve(msg.result.result.value);
  };
});
ws.close();
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
process.exit(0);

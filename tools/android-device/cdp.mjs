// The device lane's hand on the page (docker/android-emulator.sh): one
// expression evaluated in the debug apk's WebView over the DevTools protocol
// (adb forward of webview_devtools_remote_<pid>; a debug build of the shell
// enables it, wry's debug_assertions), its value printed as JSON. Promises
// are awaited. Needs node's WebSocket (node 22, or 20 with
// --experimental-websocket).
//
//   node cdp.mjs <port> <expression>
const [port, expression] = process.argv.slice(2)
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = list.find((t) => t.type === 'page') || list[0]
if (!page) {
  console.error('cdp: no page target')
  process.exit(1)
}
const ws = new WebSocket(page.webSocketDebuggerUrl)
const timer = setTimeout(() => {
  console.error('cdp: no answer in 30 s')
  process.exit(1)
}, 30000)
ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id !== 1) return
  clearTimeout(timer)
  if (m.result?.exceptionDetails) {
    console.error('cdp: ' + (m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text))
    process.exit(1)
  }
  process.stdout.write(JSON.stringify(m.result?.result?.value ?? null) + '\n')
  ws.close()
  process.exit(0)
}
ws.onerror = (e) => {
  console.error('cdp: ' + (e.message || 'websocket error'))
  process.exit(1)
}

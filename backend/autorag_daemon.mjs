// AutoRAG 검색을 켜 둔 프로세스에서 처리한다. 라이브러리와 색인을 한 번만 읽는다.
// 사용: node autorag_daemon.mjs <라이브러리 index.js 경로>
// 입력: 한 줄 JSON {id, op: "retrieve" | "reload" | "ping", query?, topK?}
// 출력: 한 줄 "@@AUTORAG@@" + JSON. 라이브러리가 찍는 다른 줄과 섞이지 않게 표시를 붙인다.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const TAG = "@@AUTORAG@@";
const send = (obj) => process.stdout.write(TAG + JSON.stringify(obj) + "\n");

const lib = await import(pathToFileURL(process.argv[2]).href);
const flags = process.env.AUTORAG_CONFIG ? { config: process.env.AUTORAG_CONFIG } : {};
let lite = lib.createAutoRAGLite({ flags, cwd: process.cwd() });
send({ ready: true });

// 여러 요청은 차례로 처리한다 (라이브러리를 동시에 써도 되는지 확인하지 못했다)
let chain = Promise.resolve();
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  chain = chain.then(() => handle(req)).catch((e) => send({ id: req.id, ok: false, error: String(e && e.message || e) }));
});
rl.on("close", () => process.exit(0));

async function handle(req) {
  if (req.op === "ping") return send({ id: req.id, ok: true });
  if (req.op === "reload") {
    lite = lib.createAutoRAGLite({ flags, cwd: process.cwd() });
    return send({ id: req.id, ok: true });
  }
  if (req.op === "retrieve") {
    const r = await lite.retrieve(String(req.query || ""), { topK: req.topK || 3 });
    const results = r.results.map((x, i) => ({
      number: i + 1, source: x.source,
      method: typeof x.metadata?.method === "string" ? x.metadata.method : "unknown",
      score: x.score, metadata: x.metadata, content: x.content,
    }));
    return send({ id: req.id, ok: true, results });
  }
  send({ id: req.id, ok: false, error: `unknown op ${req.op}` });
}

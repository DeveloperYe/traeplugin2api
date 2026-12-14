// 决定「哪些 test-*.cjs 该进全量单测」（纯函数）—— 4.5.6，4.5.15 加 @windows-only
//
// 由来：原来 suite 与 verify-docs 都用**文件名**过滤（/standalone|e2e|live|probe/i），
// 于是两次误伤：
//   · `test-keepalive.cjs` ← 名字里含 "keep**alive**"，被当成"需要活运行时"，21 个用例长期没进全量；
//   · `test-e2e-parse.cjs` ← 我新写的纯函数单测，名字含 e2e，27 个用例从没跑过。
// 结论：名字不可靠。改成**内容标记** —— 真需要活运行时（网关/浏览器/当真发请求）的脚本，
// 在文件头注释里写 `@needs-runtime`，其余一律进全量。
//
// 4.5.15 新增 `@windows-only`：只在 Windows 上有意义的测试（典型是 `icacls` ACL 收紧），
// 在非 Windows 上**显式跳过**而不是失败 —— 但跳过必须写进文件头，看得见、可审计；
// 不写就照样进全量（宁可它红，也不许"悄悄不跑"）。

const RUNTIME_MARK = /@needs-runtime/;
const WINDOWS_MARK = /@windows-only/;
const TEST_FILE = /^test-.*\.cjs$/;

/**
 * @param {string} name 文件名
 * @param {string} [head] 文件前若干行（只需包含头部注释即可）
 * @param {string} [platform] 默认 process.platform（便于单测注入）
 * @returns {boolean}
 */
function isRunnableTest(name, head = '', platform = process.platform) {
  if (!TEST_FILE.test(String(name || ''))) return false;
  const h = String(head || '').slice(0, 600);          // 只看文件头，避免正文误命中
  if (RUNTIME_MARK.test(h)) return false;
  if (WINDOWS_MARK.test(h) && platform !== 'win32') return false;
  return true;
}

/**
 * 从 [{name, head}] 里挑出该跑的。
 * @param {Array<{name:string, head?:string}>} files
 * @param {string} [platform]
 */
function pickRunnable(files, platform = process.platform) {
  return (Array.isArray(files) ? files : [])
    .filter((f) => f && isRunnableTest(f.name, f.head, platform))
    .map((f) => f.name);
}

module.exports = { isRunnableTest, pickRunnable, RUNTIME_MARK, WINDOWS_MARK };

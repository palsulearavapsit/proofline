import "server-only";
import { getQuickJS, shouldInterruptAfterDeadline } from "quickjs-emscripten";

const g = globalThis as unknown as { __piqQuickJS?: ReturnType<typeof getQuickJS> };

function quickJsModule() {
  if (!g.__piqQuickJS) g.__piqQuickJS = getQuickJS();
  return g.__piqQuickJS;
}

export interface TestRun {
  passed: number;
  total: number;
  error?: string;
}

/**
 * Runs untrusted student code inside a QuickJS WebAssembly VM: no filesystem, network, process or Node APIs,
 * with a CPU deadline and a memory cap. Never use node:vm for this; it is not a security boundary.
 */
export async function runTests(code: string, tests: { input: unknown[]; expected: unknown }[]): Promise<TestRun> {
  if (code.length > 20_000) return { passed: 0, total: tests.length, error: "Code is longer than 20,000 characters" };
  const QuickJS = await quickJsModule();
  const harness = `
${code}
;(function(){
  var tests = ${JSON.stringify(tests)};
  var ok = 0;
  for (var i = 0; i < tests.length; i++) {
    try { if (JSON.stringify(solve.apply(null, JSON.parse(JSON.stringify(tests[i].input)))) === JSON.stringify(tests[i].expected)) ok++; } catch (e) {}
  }
  return ok;
})()`;
  const runtime = QuickJS.newRuntime();
  const context = runtime.newContext();
  try {
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 1500));
    runtime.setMemoryLimit(32 * 1024 * 1024);
    const result = context.evalCode(harness);
    if (result.error) {
      runtime.removeInterruptHandler();
      const errMsg = context.getString(result.error) || "Code threw an exception";
      result.error.dispose();
      throw new Error(errMsg);
    }
    const passed = context.dump(result.value);
    result.value.dispose();
    return { passed: Number(passed) || 0, total: tests.length };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e);
    return { passed: 0, total: tests.length, error: /interrupted/i.test(msg) ? "Timed out after 1.5s (infinite loop?)" : msg.slice(0, 200) };
  } finally {
    context.dispose();
    runtime.dispose();
  }
}

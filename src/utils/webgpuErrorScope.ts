/**
 * @file webgpuErrorScope.ts
 * @description WebGPU 双错误边界（`'out-of-memory'` + `'validation'`）通用执行包装器。
 *
 * 供主线程共享清晰度运行时（`rcasRuntime.ts`）与端侧 Tile 超分 Worker（`tileSrWorker.ts`）共用，
 * 严格保证 2 次 `pushErrorScope` 与恰好 2 次 `popErrorScope` LIFO 一一配对（`Promise.allSettled`），
 * 防止异常抛出或设备丢失导致错误栈失衡或静默丢帧。
 */

/** WebGPU 双错误边界执行结果 */
export type WebGpuErrorScopeResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; isOom: boolean }

/**
 * 在 WebGPU `'out-of-memory'` 与 `'validation'` 双错误边界内执行异步或同步 GPU 工作。
 * 若传入 `device` 为 `null` 或运行环境未实现 error scope 方法，则退化为标准 `try/catch` 执行。
 */
export async function runInWebGpuErrorScopes<T>(
  device: GPUDevice | null,
  work: () => T | Promise<T>,
): Promise<WebGpuErrorScopeResult<T>> {
  const hasScopes =
    device !== null &&
    typeof device.pushErrorScope === 'function' &&
    typeof device.popErrorScope === 'function'
  if (hasScopes) {
    device.pushErrorScope('out-of-memory')
    device.pushErrorScope('validation')
  }

  let workOk = false
  let workValue: T | undefined
  let workError = ''
  try {
    const raw = work()
    if (
      raw !== null &&
      (typeof raw === 'object' || typeof raw === 'function') &&
      typeof (raw as PromiseLike<T>).then === 'function'
    ) {
      workValue = await raw
    } else {
      workValue = raw as T
    }
    workOk = true
  } catch (err) {
    workError = err instanceof Error ? err.message : String(err)
  }

  // 严格保证 2 次 push 与恰好 2 次 pop 一一配对（LIFO：先 validation 后 out-of-memory）；
  // 对同步 work() 在同一微任务同步 popErrorScope() 立即闭合作用域，杜绝跨微任务泄漏到相邻提交
  let validationErr: GPUError | null = null
  let oomErr: GPUError | null = null
  let popRejectErr = ''
  if (hasScopes) {
    const valPop = device.popErrorScope()
    const oomPop = device.popErrorScope()
    const [valRes, oomRes] = await Promise.allSettled([valPop, oomPop])
    if (valRes.status === 'fulfilled') validationErr = valRes.value
    else
      popRejectErr = valRes.reason instanceof Error ? valRes.reason.message : String(valRes.reason)
    if (oomRes.status === 'fulfilled') oomErr = oomRes.value
    else if (!popRejectErr) {
      popRejectErr = oomRes.reason instanceof Error ? oomRes.reason.message : String(oomRes.reason)
    }
  }

  if (!workOk) {
    return {
      ok: false,
      error:
        oomErr?.message || workError || validationErr?.message || popRejectErr || 'webgpu-error',
      isOom: Boolean(oomErr) || /out[- ]of[- ]memory|oom/i.test(workError),
    }
  }
  if (oomErr) {
    return { ok: false, error: oomErr.message || 'webgpu-oom', isOom: true }
  }
  if (validationErr) {
    return { ok: false, error: validationErr.message || 'webgpu-validation', isOom: false }
  }
  if (popRejectErr) {
    return { ok: false, error: popRejectErr, isOom: false }
  }
  return { ok: true, value: workValue as T }
}

/**
 * @file useLazyModal.ts
 * @description 按需异步弹窗定义工厂与统一加载失败文案单源。
 *
 * 将「`defineAsyncComponent` + 加载失败回滚回调 + 强制调用 `fail()` 解除 `pendingRequest` 挂起」
 * 收敛为极简公共入口，避免多处宿主重复样板或遗漏 `fail()` 导致重试永久失效。
 */

import {
  defineAsyncComponent,
  reactive,
  watch,
  type AsyncComponentLoader,
  type Component,
  type Ref,
} from 'vue'

/** 异步弹窗 chunk 加载失败时的全局单源错误提示文案 */
export const MODAL_LOAD_ERROR_MESSAGE = '弹窗模块加载失败，请检查网络或刷新后重试'

export interface ModalMountLatch<K extends string> {
  /** 按弹窗键记录的一次性挂载闩（首次打开后保持 true，维持关闭过渡与焦点归还） */
  mounted: Record<K, boolean>
  /** 关闭弹窗并复位对应挂载闩（供加载失败回滚使用） */
  reset: (key: K) => void
}

/**
 * 为异步弹窗列表创建单向挂载闩：首次打开后保持挂载，避免关闭时销毁组件丢失退场动画与焦点归属；
 * 异步 chunk 加载失败时通过 `reset(key)` 同时关闭开关并卸下失败实例。
 *
 * @param openRefs 弹窗键到开闭状态 Ref 的映射
 * @returns 挂载闩响应式记录与复位方法
 */
export function useModalMountLatch<K extends string>(
  openRefs: Record<K, Ref<boolean>>,
): ModalMountLatch<K> {
  const keys = Object.keys(openRefs) as K[]
  const mounted = reactive(Object.fromEntries(keys.map((key) => [key, false]))) as Record<
    K,
    boolean
  >

  watch(
    () => keys.map((key) => openRefs[key]!.value),
    (values) => {
      keys.forEach((key, index) => {
        if (values[index]) mounted[key] = true
      })
    },
  )

  function reset(key: K) {
    openRefs[key]!.value = false
    mounted[key] = false
  }

  return { mounted, reset }
}

/**
 * 定义按需加载的异步弹窗组件。
 *
 * 与宿主单向挂载闩（`*EverOpened` / `v-if`）配合使用：
 * 首次打开时触发 chunk 加载；若加载失败，先执行 `onLoadError` 复位开关与挂载闩卸载失败实例，
 * 再强制调用 `fail()` 使 Vue 清空内部 `pendingRequest`，确保用户再次点击仍可正常重试。
 *
 * @template T 目标弹窗组件类型
 * @param loader 异步组件导入函数，例如 `() => import('@/components/curator/GuestModal.vue')`
 * @param onLoadError chunk 加载失败时的回滚回调（负责复位开关、挂载闩与错误提示）
 * @returns 保留原始 Props / Emits 类型的异步包装组件
 */
export function defineLazyModal<T extends Component>(
  loader: AsyncComponentLoader<T>,
  onLoadError: () => void,
): T {
  return defineAsyncComponent<T>({
    loader,
    onError(_err, _retry, fail) {
      try {
        onLoadError()
      } finally {
        fail()
      }
    },
  })
}

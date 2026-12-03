/**
 * @file useTouchDevice.ts
 * @description 全局共享的触屏能力探测（无 hover 或粗指针）。
 * 经 createSharedComposable 收敛为单一 matchMedia 监听，避免书架上 N 张卡片各注册一份。
 */
import { createSharedComposable, useMediaQuery } from '@vueuse/core'

/** 当前设备是否以触屏为主要交互方式（`(hover: none), (pointer: coarse)`） */
export const useTouchDevice = createSharedComposable(() =>
  useMediaQuery('(hover: none), (pointer: coarse)'),
)

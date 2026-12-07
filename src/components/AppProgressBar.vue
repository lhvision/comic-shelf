<script setup lang="ts">
/**
 * @file AppProgressBar.vue
 * @description 纸间设计系统标准原子进度条组件。
 *
 * 核心特性：
 * - 纯 CSS 变量驱动（`--progress: 0~1` / `--percent: 0%~100%` / `--value` / `--max`），由原生 CSS `progress()` 函数直接驱动；
 * - GPU 合成层加速：采用 `transform: scaleX(...)` 搭配 `transform-origin` 渲染，零 Reflow 重排开销；
 * - 拟真非线性加载（Inspired by 前端侦探 xboxyan）：支持 `indeterminate` 模式，基于 `--ease-progress` (cubic-bezier(.08, .81, .29, .99)) 实现先快后慢的真实感进度模拟；
 * - 多形态变体：`track`（3px 药丸槽）、`line`（3px 贴边极细线）、`gauge`（6px 标尺刻度槽）；
 * - 多色彩语意：`accent`（朱砂红）、`success`（松石绿）、`warning`（赭石黄）、`danger`（警示红）、`reader`（暗室专用）；
 * - 完备无障碍：内置 `role="progressbar"`、`aria-valuenow`（确定态）、`aria-valuemin`、`aria-valuemax`、`aria-valuetext`、`aria-label`；
 * - 动效与无障碍降级：支持 `animated`（流光扫描动效）并在 `prefers-reduced-motion: reduce` 下静默降级。
 */

import { computed } from 'vue'
import {
  calculateProgressPercent,
  calculateFloatPercent,
  truncateProgressFloat,
} from '@/utils/progress'
import { clamp, round, toFiniteNumber } from '@/utils/math'
import { isNumber } from '@/utils/is'

const MIN_PROGRESS_MAX = 0.0001

const props = withDefaults(
  defineProps<{
    /** 当前进度值（数值，通常 0~100 或与 max 配合使用） */
    value?: number
    /** 进度最大值，默认为 100 */
    max?: number
    /** 0~1 范围的进度比例（若传入则优先于 value/max 计算） */
    progress?: number
    /** 是否处于未知进度的乐观/占位等待模拟模式（先快后慢拟真进度） */
    indeterminate?: boolean
    /** 外观形态：track (药丸槽 3px), line (极细贴边线 3px), gauge (带边框刻度槽 6px) */
    variant?: 'track' | 'line' | 'gauge'
    /** 色彩语意：accent (朱砂红), success (松石绿), warning (赭石黄), danger (警示红), reader (阅读器暗室) */
    color?: 'accent' | 'success' | 'warning' | 'danger' | 'reader'
    /** 是否启用进行中呼吸/条纹扫描流光动效 */
    animated?: boolean
    /** 是否从右向左反向生长（日漫 RTL 横向阅读模式） */
    invert?: boolean
    /** 无障碍标签文本（aria-label） */
    label?: string
    /** 无障碍数值说明文本（aria-valuetext） */
    valueText?: string
  }>(),
  {
    value: 0,
    max: 100,
    progress: undefined,
    indeterminate: false,
    variant: 'track',
    color: 'accent',
    animated: false,
    invert: false,
    label: '进度',
    valueText: undefined,
  },
)

const fraction = computed(() => {
  if (props.indeterminate) return 0
  let raw = 0
  if (isNumber(props.progress)) {
    raw = clamp(props.progress, 0, 1)
  } else {
    const safeMax = Math.max(toFiniteNumber(props.max, 100), MIN_PROGRESS_MAX)
    const safeValue = Math.max(0, toFiniteNumber(props.value, 0))
    raw = clamp(safeValue / safeMax, 0, 1)
  }
  // 高精亚像素截断（4 位精度规约）：避免 16 位浮点噪点污染 DOM 属性与 CSS 样式，在 4K 屏下亚像素精度仍达 0.38px
  return truncateProgressFloat(raw)
})

const percent = computed(() => {
  if (props.indeterminate) return 0
  if (isNumber(props.progress)) {
    return calculateFloatPercent(props.progress)
  }
  const rawMax = toFiniteNumber(props.max, 100)
  const rawVal = toFiniteNumber(props.value, 0)
  return calculateProgressPercent(rawVal, rawMax)
})

const progressStyle = computed(() => {
  const hasDirectProgress = isNumber(props.progress)
  const rawMax = toFiniteNumber(props.max, 100)
  const safeMax = hasDirectProgress
    ? rawMax >= 1
      ? rawMax
      : 100
    : Math.max(rawMax, MIN_PROGRESS_MAX)
  const safeValue = hasDirectProgress
    ? round(fraction.value * safeMax, 4)
    : Math.max(0, toFiniteNumber(props.value, 0))
  return {
    '--progress': fraction.value,
    '--percent': `${percent.value}%`,
    '--value': safeValue,
    '--max': safeMax,
  }
})
</script>

<template>
  <div
    class="app-progress-bar"
    :class="[
      `app-progress-bar--${variant}`,
      `app-progress-bar--${color}`,
      {
        'is-animated': animated,
        'is-rtl': invert,
        'is-indeterminate': indeterminate,
      },
    ]"
    role="progressbar"
    :aria-valuenow="indeterminate ? undefined : percent"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuetext="indeterminate ? '正在加载…' : valueText || `${percent}%`"
    :aria-label="label"
    :style="progressStyle"
  >
    <span class="app-progress-bar__fill" />
  </div>
</template>

<style scoped>
.app-progress-bar {
  position: relative;
  width: 100%;
  overflow: hidden;
  contain: paint;
}

/* 变体 1：track 药丸槽（3px 高度，圆角胶囊） */
.app-progress-bar--track {
  height: 3px;
  border-radius: var(--radius-pill);
  background: var(--paper-2);
}

/* 变体 2：line 极细贴边线（3px 高度，无圆角，阅读器专用） */
.app-progress-bar--line {
  height: 3px;
  border-radius: 0;
  background: var(--reader-surface-strong);
}

/* 变体 3：gauge 标尺刻度槽（6px 高度，带 1px 装订线边框） */
.app-progress-bar--gauge {
  height: 6px;
  border-radius: var(--radius-1);
  background: var(--paper-2);
  border: 1px solid var(--line);
}

/* 填充条基底：原生 CSS progress() 直接驱动 GPU scaleX，零 JS 计算回退 */
.app-progress-bar__fill {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  transform-origin: 0 50%;
  transition: if(
    media(prefers-reduced-motion: reduce): none; else: transform var(--duration-2) var(--ease-out);
  );
}

/* 仅对运行态/流光态提升 GPU 合成层，避免书架数十张静态进度条常驻独立图层 */
.app-progress-bar.is-animated .app-progress-bar__fill,
.app-progress-bar.is-indeterminate .app-progress-bar__fill {
  will-change: transform;
}

.app-progress-bar:not(.is-indeterminate) .app-progress-bar__fill {
  transform: scaleX(progress(var(--value, 0), 0, var(--max, 100)));
}

.app-progress-bar.is-rtl .app-progress-bar__fill {
  transform-origin: 100% 50%;
}

/* 色彩变体 */
.app-progress-bar--accent .app-progress-bar__fill {
  background: var(--accent);
}

.app-progress-bar--success .app-progress-bar__fill {
  background: var(--success);
}

.app-progress-bar--warning .app-progress-bar__fill {
  background: var(--warning);
}

.app-progress-bar--danger .app-progress-bar__fill {
  background: var(--danger);
}

.app-progress-bar--reader {
  background: var(--reader-surface-strong);
}

.app-progress-bar--reader .app-progress-bar__fill {
  background: var(--accent);
}

/* 运行中流光动效（克制斜纹扫描） */
.app-progress-bar.is-animated .app-progress-bar__fill::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    100deg,
    transparent 20%,
    --mix(var(--paper-0), 55%) 50%,
    transparent 80%
  );
  translate: -100% 0;
}

/* animation-name 独立声明于 if() 之外并由 @media 门控，确保 Vue scoped CSS 正确重写 @keyframes 哈希 */
@media (prefers-reduced-motion: no-preference) {
  .app-progress-bar.is-animated .app-progress-bar__fill::after {
    animation-name: app-progress-shimmer;
    animation-duration: 1.6s;
    animation-timing-function: var(--ease-out);
    animation-iteration-count: infinite;
  }

  /* 拟真非线性加载（先快后慢模拟等待） */
  .app-progress-bar.is-indeterminate .app-progress-bar__fill {
    animation-name: app-progress-simulate;
    animation-duration: 10s;
    animation-timing-function: var(--ease-progress);
    animation-fill-mode: forwards;
  }
}

@media (prefers-reduced-motion: reduce) {
  /* 减弱动效模式下不定进度条不可呈 100% 满格误导态，改为静置部分占位表达进行中 */
  .app-progress-bar.is-indeterminate .app-progress-bar__fill {
    transform: scaleX(0.35);
    opacity: 0.7;
  }
}

@keyframes app-progress-simulate {
  0% {
    transform: scaleX(0);
  }
  20% {
    transform: scaleX(0.38);
  }
  50% {
    transform: scaleX(0.68);
  }
  80% {
    transform: scaleX(0.88);
  }
  100% {
    transform: scaleX(0.96);
  }
}

@keyframes app-progress-shimmer {
  to {
    translate: 100% 0;
  }
}
</style>

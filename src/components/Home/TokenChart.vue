<template>
  <div class="token-chart" ref="chartRef"></div>
</template>

<script>
import { formatTokenCount } from './tokenUnitFormat.mjs'

function toSafeNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * 构建 ECharts option（纯函数：不读组件状态，配色 palette 与文案 labels 由调用方注入）。
 *
 * - Y 轴与 Tooltip 数值统一走 formatTokenCount（unitSystem：'cjk' 万/亿 | 'intl' K/M/B）
 * - includeCache=false 时不渲染缓存柱序列，Y 轴自动缩放到真实「输入 + 输出」量级
 * - 末尾追加一条透明的「合计」线序列：仅用于在轴触发 Tooltip 底部汇总当日合计
 *   （不进图例、不响应鼠标；轴 Tooltip 的序列筛选不看 silent，见 ECharts collectSeriesInfo）
 */
export function buildTokenChartOption({ data, unitSystem = 'intl', includeCache = true, palette, labels = {} } = {}) {
  const rows = Array.isArray(data) ? data : []
  const p = palette
  const text = {
    cache: labels.cache || 'cache',
    output: labels.output || 'output',
    input: labels.input || 'input',
    total: labels.total || 'total',
  }
  const axisFormat = (value) => formatTokenCount(value, { system: unitSystem, axis: true })
  const valueFormat = (value) => formatTokenCount(value, { system: unitSystem })

  const series = []
  const legendData = []
  const pushBar = (name, key, color, itemStyle) => {
    series.push({
      name,
      type: 'bar',
      stack: 'total',
      data: rows.map(d => toSafeNumber(d?.[key])),
      itemStyle: { color, ...itemStyle },
      barMaxWidth: 32,
      emphasis: { focus: 'series' },
    })
    legendData.push(name)
  }

  // 堆叠自下而上：缓存 → 输出 → 输入（顶部圆角）
  if (includeCache) pushBar(text.cache, 'totalCache', p.colCache)
  pushBar(text.output, 'totalOutput', p.colOutput)
  pushBar(text.input, 'totalInput', p.colInput, { borderRadius: [3, 3, 0, 0] })

  series.push({
    name: text.total,
    type: 'line',
    data: rows.map(d => toSafeNumber(d?.totalInput)
      + toSafeNumber(d?.totalOutput)
      + (includeCache ? toSafeNumber(d?.totalCache) : 0)),
    showSymbol: false,
    silent: true,
    lineStyle: { opacity: 0, width: 0 },
    itemStyle: { color: p.textDim },
    emphasis: { disabled: true },
    legendHoverLink: false,
  })

  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: p.tooltipBg,
      borderColor: p.tooltipBorder,
      textStyle: { color: p.tooltipText, fontSize: 12 },
      valueFormatter: valueFormat,
    },
    legend: {
      bottom: 0,
      data: legendData,
      // 图层显隐由「含缓存 / 仅输入输出」开关统一控制（合计行须与可见柱保持一致）
      selectedMode: false,
      textStyle: { color: p.legendText, fontSize: 11 },
      itemWidth: 10,
      itemHeight: 10,
      itemGap: 24,
    },
    grid: { left: 58, right: 10, top: 14, bottom: 36 },
    xAxis: {
      type: 'category',
      data: rows.map(d => d?.date),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: { color: p.textDim, fontSize: 10, interval: 'auto' },
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: p.gridLine } },
      axisLabel: { color: p.textDim, fontSize: 10, formatter: axisFormat },
    },
    series,
  }
}
</script>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import * as echarts from 'echarts'
import { useClaudeThemeStore } from '@mindcraft/agent'

const { t } = useI18n()

const props = defineProps({
  data: { type: Array, default: () => [] },
  // 单位体系：'cjk'（万/亿）| 'intl'（K/M/B），由 Home 的单位切换器下发
  unitSystem: { type: String, default: 'intl' },
  // false 时隐藏缓存柱序列，Y 轴缩放到真实输入 + 输出量级
  includeCache: { type: Boolean, default: true },
})

const chartRef = ref(null)
let instance = null
let resizeObserver = null

const themeStore = useClaudeThemeStore()

// 按主题适配的 ECharts 配色方案
const palette = computed(() => {
  const t = themeStore.theme
  if (t === 'light') {
    return {
      colInput: '#3b82f6', colOutput: '#b8860b', colCache: '#4a9e4a',
      textDim: '#999', legendText: '#888',
      gridLine: 'rgba(0,0,0,0.06)', axisLine: 'rgba(0,0,0,0.10)',
      tooltipBg: '#fff', tooltipBorder: '#e0e0e0', tooltipText: '#333',
    }
  }
  if (t === 'brown') {
    return {
      colInput: '#5b8cc9', colOutput: '#9b6b4a', colCache: '#6b9e6b',
      textDim: '#8b7d6b', legendText: '#8b7d6b',
      gridLine: 'rgba(0,0,0,0.05)', axisLine: 'rgba(0,0,0,0.08)',
      tooltipBg: '#fffaf5', tooltipBorder: '#d4c5b0', tooltipText: '#4a3728',
    }
  }
  if (t === 'blue') {
    return {
      colInput: '#60a5fa', colOutput: '#fbbf24', colCache: '#6ee7b7',
      textDim: '#8899aa', legendText: '#8899aa',
      gridLine: 'rgba(255,255,255,0.04)', axisLine: 'rgba(255,255,255,0.06)',
      tooltipBg: '#0d2137', tooltipBorder: '#1a3350', tooltipText: '#dde4ed',
    }
  }
  // dark (默认)
  return {
    colInput: '#4a9eff', colOutput: '#d4a84b', colCache: '#6db86d',
    textDim: '#888', legendText: '#999',
    gridLine: 'rgba(255,255,255,0.04)', axisLine: 'rgba(255,255,255,0.06)',
    tooltipBg: '#1a1a1a', tooltipBorder: '#2a2a2a', tooltipText: '#e0e0e0',
  }
})

function currentOption() {
  return buildTokenChartOption({
    data: props.data,
    unitSystem: props.unitSystem,
    includeCache: props.includeCache,
    palette: palette.value,
    labels: {
      cache: t('home.cache'),
      output: t('home.output'),
      input: t('home.input'),
      total: t('home.totalTokens'),
    },
  })
}

function initChart() {
  if (!chartRef.value || instance) return
  instance = echarts.init(chartRef.value)

  resizeObserver = new ResizeObserver(() => instance?.resize())
  resizeObserver.observe(chartRef.value)
}

// 挂载、数据 / 单位 / 图层 / 主题变化统一走这里：notMerge 全量重绘，
// 保证关闭缓存时旧序列被彻底移除（而非叠加）
function renderChart() {
  if (!chartRef.value) return
  if (!instance) initChart()
  if (!props.data?.length) return
  instance.setOption(currentOption(), true)
}

onMounted(renderChart)

watch([() => props.data, () => props.unitSystem, () => props.includeCache, palette], renderChart)

onUnmounted(() => {
  resizeObserver?.disconnect()
  instance?.dispose()
  instance = null
})
</script>

<style lang="scss" scoped>
.token-chart {
  width: 100%;
  height: 220px;
}
</style>

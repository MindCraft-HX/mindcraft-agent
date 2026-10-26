<template>
  <!--
    报告视图（单主舞台·模式二）：渲染 ReportDocument 契约（交接 §5）。
    结论/依据/下一步 → 指标 → 优先异常 → 建议 Proposal → 数据来源。
    悬空 evidenceRefs 经 validateReportEvidenceRefs 降级（隐藏定位入口，
    不渲染破损数据）。
  -->
  <div class="wa-report">
    <template v-if="report">
      <header class="wa-report-head">
        <div class="wa-report-head-main">
          <h2>{{ report.title }}</h2>
          <p>
            {{ $t('webapp.report.generatedAt', { time: formatTime(report.generatedAt) }) }}
            · {{ $t('webapp.report.dataAsOf', { date: formatDate(report.dataAsOf) }) }}
            · {{ $t('webapp.report.readonlyNote') }}
          </p>
        </div>
        <span v-if="report.status === 'awaiting-confirmation'" class="wa-report-badge">{{ $t('webapp.report.pendingBadge') }}</span>
      </header>

      <section class="wa-report-summary">
        <article>
          <h3>{{ $t('webapp.report.conclusion') }}</h3>
          <p>{{ report.summary.conclusion }}</p>
        </article>
        <article v-if="report.summary.basis">
          <h3>{{ $t('webapp.report.basis') }}</h3>
          <p>{{ report.summary.basis }}</p>
        </article>
        <article v-if="report.summary.nextStep">
          <h3>{{ $t('webapp.report.nextStep') }}</h3>
          <p>{{ report.summary.nextStep }}</p>
        </article>
      </section>

      <section v-if="report.metrics.length" class="wa-report-metrics">
        <div v-for="metric in report.metrics" :key="metric.id" class="wa-report-metric">
          <small>{{ metric.label }}</small>
          <b>{{ metric.value }}<em v-if="metric.unit">{{ metric.unit }}</em>
            <span v-if="metric.trend === 'up'" class="wa-trend is-up" aria-hidden="true">↑</span>
            <span v-else-if="metric.trend === 'down'" class="wa-trend is-down" aria-hidden="true">↓</span>
          </b>
        </div>
      </section>

      <section v-if="report.findings.length">
        <h3 class="wa-report-section">{{ $t('webapp.report.findings') }}</h3>
        <ul class="wa-report-findings">
          <li v-for="finding in report.findings" :key="finding.id" :class="`is-${finding.severity}`">
            <span class="wa-finding-dot" aria-hidden="true"></span>
            <div>
              <p class="wa-finding-title">{{ finding.title }}</p>
              <p v-if="finding.detail" class="wa-finding-detail">{{ finding.detail }}</p>
            </div>
          </li>
        </ul>
      </section>

      <section v-if="report.proposal" class="wa-report-proposal" :class="`is-${report.proposal.status}`">
        <h3>{{ $t('webapp.report.proposalTitle') }}</h3>
        <p class="wa-proposal-name">
          {{ report.proposal.title }}
          <span v-if="report.proposal.itemCount" class="wa-proposal-count">{{ $t('webapp.report.proposalCount', { count: report.proposal.itemCount }) }}</span>
        </p>
        <p v-if="report.proposal.description" class="wa-proposal-desc">{{ report.proposal.description }}</p>
        <div class="wa-proposal-actions">
          <template v-if="report.proposal.status === 'pending'">
            <button type="button" @click="showJson = !showJson">{{ $t('webapp.report.previewJson') }}</button>
            <button type="button" class="is-danger" @click="controller.decideProposal('rejected')">{{ $t('webapp.report.reject') }}</button>
            <button type="button" class="is-primary" @click="controller.decideProposal('confirmed')">{{ $t('webapp.report.confirm') }}</button>
          </template>
          <span v-else class="wa-proposal-status">{{ $t(report.proposal.status === 'confirmed' ? 'webapp.report.confirmed' : 'webapp.report.rejectedStatus') }}</span>
        </div>
        <pre v-if="showJson" class="wa-proposal-json">{{ proposalJson }}</pre>
      </section>

      <section v-if="report.evidence.length">
        <h3 class="wa-report-section">{{ $t('webapp.report.evidence') }}</h3>
        <ul class="wa-report-evidence">
          <li v-for="item in report.evidence" :key="item.id">
            <span class="wa-evidence-pack">{{ item.packId }}</span>
            <span v-if="item.count" class="wa-evidence-count">{{ $t('webapp.report.evidenceCount', { count: item.count }) }}</span>
            <span v-if="item.note" class="wa-evidence-note">{{ item.note }}</span>
            <button
              v-if="canLocate(item.id)"
              type="button"
              class="wa-evidence-locate"
              @click="controller.focusEvidence(item.id)"
            >{{ $t('webapp.report.locate') }}</button>
          </li>
        </ul>
      </section>
    </template>

    <div v-else class="wa-report-empty">
      <p>{{ $t('webapp.report.empty') }}</p>
    </div>
  </div>
</template>

<script setup>
/**
 * WebappStageReport —— 报告模式视图。纯渲染 ReportDocument；确认/拒绝与
 * 证据定位经 controller 委托舞台模型（红线：写入只落草稿流，宿主不代写）。
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { evidenceLocateLevels } from './protocol/reportDocument.mjs'

defineOptions({ name: 'WebappStageReport' })

const props = defineProps({
  controller: { type: Object, required: true },
})

const { locale } = useI18n()
const showJson = ref(false)

const report = computed(() => props.controller.report.value)
const locateLevels = computed(() => evidenceLocateLevels(report.value))

/** 悬空引用（引用不存在的证据）不给定位入口；V1 深链接档也允许定位。 */
function canLocate(evidenceId) {
  if (!report.value) return false
  const level = locateLevels.value.get(evidenceId)
  return Boolean(level && level !== 'none')
}

const proposalJson = computed(() => {
  const proposal = report.value?.proposal
  if (!proposal) return ''
  return JSON.stringify(proposal, null, 2)
})

function formatTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString(locale.value || 'zh-CN', { hour: '2-digit', minute: '2-digit' })
}
function formatDate(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(locale.value || 'zh-CN', { month: 'long', day: 'numeric' })
}
</script>

<style scoped>
.wa-report {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 20px 26px 28px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  background: var(--cc-bg, #ffffff);
}

.wa-report-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.wa-report-head h2 { margin: 0 0 4px; font-size: 18px; color: var(--cc-text, #334155); }
.wa-report-head p { margin: 0; font-size: 12px; color: var(--cc-text-muted, #94a3b8); }
.wa-report-badge {
  flex: none;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--cc-warning-soft, rgba(217, 119, 6, 0.12));
  color: var(--cc-warning, #d97706);
  font-size: 12px;
  font-weight: 600;
}

.wa-report-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
.wa-report-summary article {
  padding: 12px 14px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 10px;
}
.wa-report-summary h3 { margin: 0 0 6px; font-size: 12px; color: var(--cc-text-dim, #64748b); }
.wa-report-summary p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--cc-text, #334155); }

.wa-report-metrics { display: flex; gap: 12px; flex-wrap: wrap; }
.wa-report-metric {
  min-width: 128px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.04));
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.wa-report-metric small { font-size: 12px; color: var(--cc-text-dim, #64748b); }
.wa-report-metric b { font-size: 18px; color: var(--cc-text, #334155); }
.wa-report-metric em { font-size: 12px; font-style: normal; margin-left: 4px; color: var(--cc-text-dim, #64748b); }
.wa-trend { margin-left: 6px; font-size: 13px; }
.wa-trend.is-up { color: var(--cc-warning, #d97706); }
.wa-trend.is-down { color: var(--cc-success, #16a34a); }

.wa-report-section { margin: 0 0 8px; font-size: 13px; color: var(--cc-text-dim, #64748b); }

.wa-report-findings { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.wa-report-findings li {
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 10px;
}
.wa-finding-dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 6px; flex: none; background: var(--cc-text-muted, #94a3b8); }
.wa-report-findings li.is-critical .wa-finding-dot { background: var(--cc-danger, #dc2626); }
.wa-report-findings li.is-warning .wa-finding-dot { background: var(--cc-warning, #d97706); }
.wa-report-findings li.is-info .wa-finding-dot { background: var(--cc-primary, #2563eb); }
.wa-finding-title { margin: 0; font-size: 13px; font-weight: 600; color: var(--cc-text, #334155); }
.wa-finding-detail { margin: 2px 0 0; font-size: 12.5px; color: var(--cc-text-dim, #64748b); line-height: 1.6; }

.wa-report-proposal {
  padding: 14px 16px;
  border: 1px solid var(--cc-primary, #2563eb);
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--cc-primary-soft, rgba(37, 99, 235, 0.05));
}
.wa-report-proposal.is-confirmed { border-color: var(--cc-success, #16a34a); background: rgba(22, 163, 74, 0.05); }
.wa-report-proposal.is-rejected { border-color: var(--cc-border-medium, #d4deea); background: transparent; opacity: 0.75; }
.wa-report-proposal h3 { margin: 0; font-size: 12px; color: var(--cc-text-dim, #64748b); }
.wa-proposal-name { margin: 0; font-size: 14px; font-weight: 600; color: var(--cc-text, #334155); }
.wa-proposal-count { margin-left: 8px; font-size: 12px; font-weight: 400; color: var(--cc-text-dim, #64748b); }
.wa-proposal-desc { margin: 0; font-size: 12.5px; line-height: 1.6; color: var(--cc-text-dim, #64748b); }
.wa-proposal-actions { display: flex; gap: 8px; align-items: center; }
.wa-proposal-actions button {
  padding: 6px 14px;
  border-radius: 8px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  background: transparent;
  font-size: 12.5px;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
}
.wa-proposal-actions button.is-primary { border-color: var(--cc-primary, #2563eb); background: var(--cc-primary, #2563eb); color: #fff; }
.wa-proposal-actions button.is-danger { color: var(--cc-danger, #dc2626); border-color: var(--cc-danger, #dc2626); }
.wa-proposal-status { font-size: 12.5px; color: var(--cc-text-dim, #64748b); }
.wa-proposal-json {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--cc-bg-code, #0f172a);
  color: #dbe6f5;
  font-size: 11.5px;
  line-height: 1.5;
  overflow: auto;
  max-height: 220px;
}

.wa-report-evidence { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.wa-report-evidence li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--cc-border-light, #e8eef5);
  border-radius: 8px;
  font-size: 12.5px;
}
.wa-evidence-pack { font-weight: 600; color: var(--cc-text, #334155); }
.wa-evidence-count { color: var(--cc-primary, #2563eb); }
.wa-evidence-note { color: var(--cc-text-muted, #94a3b8); flex: 1; min-width: 0; }
.wa-evidence-locate {
  margin-left: auto;
  padding: 3px 10px;
  border-radius: 6px;
  border: 1px solid var(--cc-border-medium, #d4deea);
  background: transparent;
  color: var(--cc-primary, #2563eb);
  font-size: 12px;
  cursor: pointer;
}

.wa-report-empty { margin: auto; color: var(--cc-text-muted, #94a3b8); font-size: 13px; }
</style>

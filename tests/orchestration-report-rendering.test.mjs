import test from 'node:test'
import assert from 'node:assert/strict'
import { createRenderer, h, nextTick, reactive } from 'vue'

import {
  renderContent,
  sliceMarkdownAtSafeBoundary,
} from '../packages/agent/src/components/agentCommon/render.js'
import { loadSfc } from './helpers/sfc-ssr.mjs'

const richEnhancerStub = { useRichMarkdownEnhancer: () => ({}) }

function mountSfc(component, props) {
  const renderer = createRenderer({
    createElement: tag => ({ tag, children: [], props: {}, text: '', innerHTML: '' }),
    createText: text => ({ text, children: [], props: {} }),
    createComment: text => ({ comment: text, children: [], props: {} }),
    setText: (node, text) => { node.text = text },
    setElementText: (node, text) => { node.text = text },
    insert: (child, parent, anchor) => {
      if (!parent?.children) return
      child.parent = parent
      const anchorIndex = anchor ? parent.children.indexOf(anchor) : -1
      if (anchorIndex >= 0) parent.children.splice(anchorIndex, 0, child)
      else parent.children.push(child)
    },
    remove: child => {
      const siblings = child?.parent?.children
      const index = siblings ? siblings.indexOf(child) : -1
      if (index >= 0) siblings.splice(index, 1)
    },
    patchProp: (el, key, _prev, next) => {
      if (key === 'innerHTML') el.innerHTML = next
      else el.props[key] = next
    },
    parentNode: node => node?.parent || null,
    nextSibling: node => {
      const siblings = node?.parent?.children
      const index = siblings ? siblings.indexOf(node) : -1
      return index >= 0 ? siblings[index + 1] || null : null
    },
  })
  const Host = { render: () => h(component, props) }
  const root = { tag: 'root', children: [], props: {} }
  const app = renderer.createApp(Host)
  app.config.globalProperties.$t = key => key
  app.mount(root)
  return { app, root }
}

function findNode(node, predicate) {
  if (predicate(node)) return node
  for (const child of node?.children || []) {
    const found = findNode(child, predicate)
    if (found) return found
  }
  return null
}

test('sliceMarkdownAtSafeBoundary never splits a fence, table, link, inline code, or bold span', () => {
  const short = '### 短文本\n\n**完整**'
  assert.equal(sliceMarkdownAtSafeBoundary(short, 100), short)

  const fenced = `前言保留\n\n\`\`\`js\n${'const value = 1;\n'.repeat(20)}\`\`\`\n结尾`
  const fencePreview = sliceMarkdownAtSafeBoundary(fenced, fenced.indexOf('const value') + 20)
  assert.match(fencePreview, /^前言保留\n\n…$/)
  assert.doesNotMatch(fencePreview, /```|const value/)

  const table = '前言保留\n\n| 名称 | 状态 |\n| --- | --- |\n| 会话 | 已完成 |\n\n结尾'
  const tablePreview = sliceMarkdownAtSafeBoundary(table, table.indexOf('| 会话') + 4)
  assert.equal(tablePreview, '前言保留\n\n…')
  assert.doesNotMatch(tablePreview, /\| 名称/)

  const linked = '前缀保留 [filename.vue](file:///D:/workspace/filename.vue) 尾部'
  const linkPreview = sliceMarkdownAtSafeBoundary(linked, linked.indexOf('file:///') + 8)
  assert.equal(linkPreview, '前缀保留\n\n…')
  assert.doesNotMatch(linkPreview, /filename\.vue|file:\/\/\//)

  const inlineCode = '前缀保留 `unfinished code here` 尾部'
  assert.equal(sliceMarkdownAtSafeBoundary(inlineCode, 22), '前缀保留\n\n…')
  const bold = '前缀保留 **unfinished bold here** 尾部'
  assert.equal(sliceMarkdownAtSafeBoundary(bold, 24), '前缀保留\n\n…')
})

test('medium orchestration report toggles only CSS class with zero re-render or HTML rebuild', async () => {
  const relative = 'packages/agent/src/components/agentCommon/components/messages/OrchestrationReportContent.vue'
  const renderCalls = []
  const { component } = loadSfc(relative, 'report-shared-html-toggle', {
    '../../render.js': {
      renderContent(text, source) {
        renderCalls.push({ text, source })
        return renderContent(text, source)
      },
      sliceMarkdownAtSafeBoundary,
    },
    '../../composables/useRichMarkdownEnhancer.js': richEnhancerStub,
  })
  const text = [
    '【编排汇报】',
    '',
    '### 已完成',
    '',
    '- **统一渲染** 与 `renderContent`',
    '',
    '| 项目 | 状态 |',
    '| --- | --- |',
    '| 测试 | 通过 |',
    '',
    `${'补充说明 '.repeat(160)}[报告文件](file:///D:/workspace/Report.md)`,
  ].join('\n')
  assert.ok(text.length > 900 && text.length <= 12000)

  const msg = reactive({ expanded: false })
  const { app, root } = mountSfc(component, { msg, text, source: 'test:report' })
  try {
    await nextTick()
    const content = findNode(root, node => String(node.props?.class || '').includes('msg-text'))
    const toggle = findNode(root, node => node.tag === 'button')
    assert.ok(content && toggle)
    assert.match(content.props.class, /is-collapsed/)
    const originalHtml = content.innerHTML
    assert.equal(originalHtml, renderContent(text, 'test:report'))
    assert.match(originalHtml, /data-path-candidate=/)
    assert.doesNotMatch(originalHtml, /\[报告文件\]\(file:/)
    assert.equal(renderCalls.length, 1)

    toggle.props.onClick({})
    await nextTick()
    assert.equal(msg.expanded, true)
    assert.doesNotMatch(content.props.class, /is-collapsed/)
    assert.equal(content.innerHTML, originalHtml, 'expand keeps byte-identical rendered HTML')
    assert.equal(renderCalls.length, 1, 'expand/collapse does not re-parse medium Markdown')

    toggle.props.onClick({})
    await nextTick()
    assert.match(content.props.class, /is-collapsed/)
    assert.equal(content.innerHTML, originalHtml)
    assert.equal(renderCalls.length, 1)
  } finally {
    app.unmount()
  }
})

test('oversized orchestration report uses safe preview and restores full HTML on expand', async () => {
  const relative = 'packages/agent/src/components/agentCommon/components/messages/OrchestrationReportContent.vue'
  const { component } = loadSfc(relative, 'report-safe-long-toggle', {
    '../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
    '../../composables/useRichMarkdownEnhancer.js': richEnhancerStub,
  })
  const text = [
    '【编排汇报】',
    '',
    '前置结论',
    '',
    '```js',
    ...Array.from({ length: 800 }, (_, i) => `const line${i} = ${i};`),
    '```',
    '',
    '完整末尾-FINAL_REPORT_END',
  ].join('\n')
  assert.ok(text.length > 12000)

  const msg = reactive({ expanded: false })
  const { app, root } = mountSfc(component, { msg, text, source: 'test:long-report' })
  try {
    await nextTick()
    const content = findNode(root, node => String(node.props?.class || '').includes('msg-text'))
    const toggle = findNode(root, node => node.tag === 'button')
    assert.doesNotMatch(content.innerHTML, /FINAL_REPORT_END/)
    assert.doesNotMatch(content.innerHTML, /code-block/, 'a fence cut by the 12k fuse is omitted as a whole')
    assert.match(content.innerHTML, /前置结论/)

    toggle.props.onClick({})
    await nextTick()
    assert.match(content.innerHTML, /FINAL_REPORT_END/)
    assert.match(content.innerHTML, /code-block/)
    assert.equal(content.innerHTML, renderContent(text, 'test:long-report'))
  } finally {
    app.unmount()
  }
})

test('ToolAgent renders description Markdown but defers prompt parsing until details opens', async () => {
  const relative = 'packages/agent/src/components/agentCommon/components/messages/tools/ToolAgent.vue'
  const renderCalls = []
  const subagentCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs')
  const { component } = loadSfc(relative, 'tool-agent-lazy-markdown', {
    './subagentCard.mjs': subagentCardModule,
    '../../../render.js': {
      renderContent(text, source) {
        renderCalls.push({ text, source })
        return renderContent(text, source)
      },
    },
    '../../../composables/useRichMarkdownEnhancer.js': richEnhancerStub,
  })
  const msg = {
    text: JSON.stringify({
      subagent_type: 'Explore',
      description: '**子代理任务** 使用 `renderContent`',
      prompt: '### 执行指令\n\n读取 [ToolAgent.vue](file:///D:/workspace/ToolAgent.vue)',
    }),
  }
  const { app, root } = mountSfc(component, { msg })
  try {
    await nextTick()
    assert.equal(renderCalls.length, 1, 'only the visible description is initially parsed')
    assert.equal(renderCalls[0].source, 'Agent:ToolAgent:description')
    const description = findNode(root, node => String(node.props?.class || '').includes('agent-desc'))
    assert.match(description.innerHTML, /<strong>子代理任务<\/strong>/)
    assert.equal(findNode(root, node => String(node.props?.class || '').includes('agent-prompt ')), null)

    const details = findNode(root, node => node.tag === 'details')
    details.props.onToggle({ target: { open: true } })
    await nextTick()
    assert.equal(renderCalls.length, 2, 'prompt parses exactly once when details opens')
    assert.equal(renderCalls[1].source, 'Agent:ToolAgent:prompt')
    const prompt = findNode(root, node => String(node.props?.class || '').includes('agent-prompt '))
    assert.ok(prompt)
    assert.match(prompt.innerHTML, /<h3 class="md-h3">执行指令<\/h3>/)
    assert.match(prompt.innerHTML, /data-path-candidate=/)

    details.props.onToggle({ target: { open: false } })
    await nextTick()
    details.props.onToggle({ target: { open: true } })
    await nextTick()
    assert.equal(renderCalls.length, 3, 'remounting prompt reuses renderContent cache; wrapper observes the call')
    assert.equal(renderContent(msg.text ? JSON.parse(msg.text).prompt : '', 'Agent:ToolAgent:prompt'), prompt.innerHTML)
  } finally {
    app.unmount()
  }
})

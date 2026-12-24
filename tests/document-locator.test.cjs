const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const {
  __test__,
  openDocumentCandidate,
} = require('../electron/mainModules/documentLocator')

function normalize(value) {
  return path.win32.normalize(value)
}

test('resolveCandidatePath prefers workspaceRoot before cwd and fallback', async () => {
  const workspaceRoot = 'D:\\repo'
  const cwd = 'D:\\repo\\src'
  const existingPaths = new Set([
    normalize('D:\\repo\\docs\\index.md'),
    normalize('D:\\repo\\src\\docs\\index.md'),
  ])

  const result = await __test__.resolveCandidatePath({
    rawText: 'docs/index.md',
    workspaceRoot,
    cwd,
    pathExists: (value) => existingPaths.has(normalize(value)),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })

  assert.equal(result.ok, true)
  assert.equal(normalize(result.filePath), normalize('D:\\repo\\docs\\index.md'))
  assert.equal(result.matchType, 'workspace-relative')
})

test('resolveCandidatePath accepts absolute file paths', async () => {
  const absolutePath = 'D:\\repo\\docs\\index.md'
  const result = await __test__.resolveCandidatePath({
    rawText: absolutePath,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'absolute')
  assert.equal(normalize(result.filePath), normalize(absolutePath))
})

test('resolveCandidatePath accepts file:// absolute file paths', async () => {
  const absolutePath = 'D:\\repo\\docs\\index.md'
  const result = await __test__.resolveCandidatePath({
    rawText: 'file:///D:/repo/docs/index.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'absolute')
  assert.equal(result.rawText, 'D:/repo/docs/index.md')
  assert.equal(normalize(result.filePath), normalize(absolutePath))
})

test('resolveCandidatePath accepts slash-prefixed windows absolute file paths', async () => {
  const absolutePath = 'D:\\repo\\docs\\index.md'
  const result = await __test__.resolveCandidatePath({
    rawText: '/D:/repo/docs/index.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'absolute')
  assert.equal(result.rawText, '/D:/repo/docs/index.md')
  assert.equal(normalize(result.filePath), normalize(absolutePath))
})

test('resolveCandidatePath falls back to cwd when workspaceRoot misses', async () => {
  const cwdTarget = 'D:\\repo\\src\\notes\\readme.md'
  const result = await __test__.resolveCandidatePath({
    rawText: 'notes/readme.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize(cwdTarget),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'cwd-relative')
  assert.equal(normalize(result.filePath), normalize(cwdTarget))
})

test('resolveCandidatePath returns multiple matches when fallback is ambiguous', async () => {
  const result = await __test__.resolveCandidatePath({
    rawText: 'index.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: () => false,
    searchFiles: async () => ({
      ok: true,
      files: ['docs/index.md', 'archive/index.md'],
      suggestions: ['docs/index.md', 'archive/index.md'],
    }),
  })

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'multiple-matches')
  assert.deepEqual(result.matches, ['docs/index.md', 'archive/index.md'])
})

test('resolveCandidatePath uses fallback when exactly one file matches', async () => {
  const result = await __test__.resolveCandidatePath({
    rawText: 'index.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: () => false,
    searchFiles: async () => ({
      ok: true,
      files: ['docs/index.md'],
      suggestions: ['docs/index.md'],
    }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'rg-fallback')
  assert.equal(normalize(result.filePath), normalize('D:\\repo\\docs\\index.md'))
})

test('resolveCandidatePath filters fallback file lists by candidate suffix', async () => {
  const result = await __test__.resolveCandidatePath({
    rawText: 'docs/index.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: () => false,
    searchFiles: async () => ({
      ok: true,
      files: ['README.md', 'docs/index.md', 'src/main.js'],
      suggestions: [],
    }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'rg-fallback')
  assert.equal(normalize(result.filePath), normalize('D:\\repo\\docs\\index.md'))
})

test('resolveCandidatePath trims Chinese punctuation from rendered path candidates', async () => {
  const target = 'D:\\repo\\docs\\agent-architecture.md'
  const result = await __test__.resolveCandidatePath({
    rawText: 'docs/agent-architecture.md。',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize(target),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'workspace-relative')
  assert.equal(result.rawText, 'docs/agent-architecture.md')
  assert.equal(normalize(result.filePath), normalize(target))
})

test('inferOpenMode routes markdown and code files into in-app viewers', () => {
  assert.equal(__test__.inferOpenMode('D:\\repo\\docs\\note.md'), 'mdViewer')
  assert.equal(__test__.inferOpenMode('D:\\repo\\src\\main.js'), 'textViewer')
  assert.equal(__test__.inferOpenMode('D:\\repo\\tests\\local-search.test.cjs'), 'textViewer')
  assert.equal(__test__.inferOpenMode('D:\\repo\\tests\\agent-markdown-render.test.mjs'), 'textViewer')
  assert.equal(__test__.inferOpenMode('D:\\repo\\assets\\logo.png'), 'imageViewer')
  assert.equal(__test__.inferOpenMode('D:\\repo\\assets\\photo.AVIF'), 'imageViewer')
  assert.equal(__test__.inferOpenMode('D:\\repo\\assets\\report.xlsx'), 'system-default')
  assert.equal(__test__.inferOpenMode('D:\\repo\\dist\\archive.zip'), 'system-default')
})

test('openDocumentCandidate opens supported files in md viewer payload', async () => {
  const payloads = []
  const result = await openDocumentCandidate({
    rawText: 'docs/index.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize('D:\\repo\\docs\\index.md'),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => payloads.push(payload),
    openWithDefault: async () => '',
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'mdViewer')
  assert.equal(payloads.length, 1)
  assert.equal(payloads[0].name, 'index.md')
  assert.equal(payloads[0].size, 0)
  assert.equal(normalize(payloads[0].filePath), normalize('D:\\repo\\docs\\index.md'))
})

test('openDocumentCandidate falls back to system default for unsupported files', async () => {
  const opened = []
  const result = await openDocumentCandidate({
    rawText: 'assets/report.xlsx',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize('D:\\repo\\assets\\report.xlsx'),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async () => {
      throw new Error('should not open in md viewer')
    },
    openWithDefault: async (filePath) => {
      opened.push(filePath)
      return ''
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'system-default')
  assert.equal(opened.length, 1)
  assert.equal(normalize(opened[0]), normalize('D:\\repo\\assets\\report.xlsx'))
})

test('openDocumentCandidate allows agent-message extensionless absolute paths outside workspace', async () => {
  // 安全门收窄（beta.6 实测反馈）：工作区外 ≠ 风险，agent 本就有全盘读写权。
  // 无扩展名文件不再一刀切，走系统默认打开（无关联时系统弹"选择打开方式"）。
  const payloads = []
  const opened = []
  const result = await openDocumentCandidate({
    rawText: 'C:\\Users\\alice\\.ssh\\id_rsa',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    source: 'agent-message',
    pathExists: (value) => normalize(value) === normalize('C:\\Users\\alice\\.ssh\\id_rsa'),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => payloads.push(payload),
    openWithDefault: async (filePath) => {
      opened.push(filePath)
      return ''
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'system-default')
  assert.equal(opened.length, 1)
  assert.equal(normalize(opened[0]), normalize('C:\\Users\\alice\\.ssh\\id_rsa'))
  assert.equal(payloads.length, 0)
})

test('openDocumentCandidate opens agent-message image outside workspace in image viewer', async () => {
  // 用户实测确切场景：agent 写到 D:\tmp 的截图直接在文档模块只读预览
  const payloads = []
  const opened = []
  const result = await openDocumentCandidate({
    rawText: 'D:\\tmp\\wasm-poc\\layout-v2.png',
    workspaceRoot: 'D:\\repo\\gaotongfont-web',
    cwd: 'D:\\repo\\gaotongfont-web',
    source: 'agent-message',
    pathExists: (value) => normalize(value) === normalize('D:\\tmp\\wasm-poc\\layout-v2.png'),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => payloads.push(payload),
    openWithDefault: async (filePath) => {
      opened.push(filePath)
      return ''
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'imageViewer')
  assert.equal(payloads.length, 1)
  assert.equal(payloads[0].openMode, 'imageViewer')
  assert.equal(normalize(payloads[0].filePath), normalize('D:\\tmp\\wasm-poc\\layout-v2.png'))
  assert.equal(opened.length, 0)
})

test('openDocumentCandidate blocks agent-message executables outside workspace', async () => {
  const opened = []
  const result = await openDocumentCandidate({
    rawText: 'D:\\tmp\\poc\\demo.exe',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    pathExists: (value) => normalize(value) === normalize('D:\\tmp\\poc\\demo.exe'),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async () => {
      throw new Error('should not open in viewer')
    },
    openWithDefault: async (filePath) => {
      opened.push(filePath)
      return ''
    },
  })

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'blocked-executable-file')
  assert.equal(opened.length, 0, 'shell.openPath must never see an executable')
})

test('openDocumentCandidate opens agent-message directory outside workspace', async () => {
  const opened = []
  const dirPath = 'D:\\tmp\\wasm-poc'
  const result = await openDocumentCandidate({
    rawText: dirPath,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    pathExists: () => true,
    statPath: (value) => ({ isDirectory: () => normalize(value) === normalize(dirPath) }),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async () => {
      throw new Error('should not open in viewer')
    },
    openWithDefault: async (filePath) => {
      opened.push(filePath)
      return ''
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'system-default')
  assert.equal(opened.length, 1)
  assert.equal(normalize(opened[0]), normalize(dirPath))
})

test('openDocumentCandidate shows agent-message markdown outside workspace in viewer', async () => {
  const payloads = []
  const result = await openDocumentCandidate({
    rawText: 'D:\\tmp\\notes\\plan.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    pathExists: (value) => normalize(value) === normalize('D:\\tmp\\notes\\plan.md'),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => payloads.push(payload),
    openWithDefault: async () => {
      throw new Error('should not shell-open md')
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'mdViewer')
  assert.equal(payloads.length, 1)
  assert.equal(normalize(payloads[0].filePath), normalize('D:\\tmp\\notes\\plan.md'))
})

test('openDocumentCandidate blocks agent-message UNC paths before any filesystem probe', async () => {
  // NTLM 泄露防线：对不可信主机的 SMB 探测（连 existsSync 都算）必须前置
  // 拦截 —— pathExists/searchFiles 一次都不能被调到。
  let probed = 0
  let searched = 0
  const result = await openDocumentCandidate({
    rawText: '\\\\attacker.example\\share\\layout-v2.png',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    pathExists: () => {
      probed += 1
      return false
    },
    searchFiles: async () => {
      searched += 1
      return { ok: true, files: [], suggestions: [] }
    },
    openMdPayload: async () => {
      throw new Error('should not open')
    },
    openWithDefault: async () => {
      throw new Error('should not open')
    },
  })

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'blocked-network-path')
  assert.equal(probed, 0, 'must not touch the filesystem for agent UNC candidates')
  assert.equal(searched, 0)
})

test('openDocumentCandidate blocks agent-message double-slash network paths too', async () => {
  const result = await openDocumentCandidate({
    rawText: '//attacker.example/share/layout-v2.png',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    pathExists: () => {
      throw new Error('must not probe')
    },
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async () => {
      throw new Error('should not open')
    },
    openWithDefault: async () => {
      throw new Error('should not open')
    },
  })

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'blocked-network-path')
})

test('openDocumentCandidate does not pre-block non-agent UNC candidates', async () => {
  // 非 agent-message 来源保持旧行为：不做前置拦截，照常走解析流程
  const result = await openDocumentCandidate({
    rawText: '\\\\lan-nas\\docs\\plan.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: '',
    pathExists: () => false,
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'not-found')
})

test('openDocumentCandidate allows agent-message absolute paths inside workspace', async () => {
  const payloads = []
  const result = await openDocumentCandidate({
    rawText: 'D:\\repo\\docs\\index.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    source: 'agent-message',
    pathExists: (value) => normalize(value) === normalize('D:\\repo\\docs\\index.md'),
    realpath: (value) => {
      if (normalize(value) === normalize('D:\\repo')) return normalize('D:\\repo')
      if (normalize(value) === normalize('D:\\repo\\src')) return normalize('D:\\repo\\src')
      if (normalize(value) === normalize('D:\\repo\\docs\\index.md')) return normalize('D:\\repo\\docs\\index.md')
      throw new Error('missing path')
    },
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => payloads.push(payload),
    openWithDefault: async () => '',
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'mdViewer')
  assert.equal(payloads.length, 1)
  assert.equal(normalize(payloads[0].filePath), normalize('D:\\repo\\docs\\index.md'))
})

test('openDocumentCandidate blocks agent-message symlink escape to executable', async () => {
  // realpath 防逃逸仍然有效：工作区内链接指向工作区外的可执行文件，
  // 经 realpath 判定"实际在工作区外"+ 可执行扩展名 → 拦截。
  const payloads = []
  const linkPath = 'D:\\repo\\linked\\dist\\setup.exe'
  const outsidePath = 'C:\\Users\\alice\\payload.exe'
  const result = await openDocumentCandidate({
    rawText: linkPath,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    pathExists: (value) => normalize(value) === normalize(linkPath),
    realpath: (value) => {
      if (normalize(value) === normalize('D:\\repo')) return normalize('D:\\repo')
      if (normalize(value) === normalize(linkPath)) return normalize(outsidePath)
      throw new Error('missing path')
    },
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => payloads.push(payload),
    openWithDefault: async () => '',
  })

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'blocked-executable-file')
  assert.equal(payloads.length, 0)
})

test('normalizeCandidate strips trailing line/column suffixes', () => {
  assert.equal(__test__.normalizeCandidate('src/app.js:42'), 'src/app.js')
  assert.equal(__test__.normalizeCandidate('D:\\repo\\src\\app.js:42'), 'D:\\repo\\src\\app.js')
  assert.equal(__test__.normalizeCandidate('src/app.js:42:10'), 'src/app.js')
  assert.equal(__test__.normalizeCandidate('src/app.js:42-58'), 'src/app.js')
  // 尾部标点先剥再剥行号
  assert.equal(__test__.normalizeCandidate('src/app.js:42.'), 'src/app.js')
  // 无行号 / Windows 盘符不受影响
  assert.equal(__test__.normalizeCandidate('src/app.js'), 'src/app.js')
  assert.equal(__test__.normalizeCandidate('D:\\repo\\app.js'), 'D:\\repo\\app.js')
})

test('resolveCandidatePath resolves absolute path carrying a line suffix', async () => {
  const absolutePath = 'D:\\repo\\src\\app.js'
  const result = await __test__.resolveCandidatePath({
    rawText: 'D:\\repo\\src\\app.js:42',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })
  assert.equal(result.ok, true)
  assert.equal(normalize(result.filePath), normalize(absolutePath))
})

// ── 聊天内文件夹/文件路径点击直达 ────────────────────────────────────────────

test('stripRootRelativeVariants adds a de-slashed variant for /rooted paths only', () => {
  assert.deepEqual(__test__.stripRootRelativeVariants('/docs/hmi-engine/widgets-basic'), [
    '/docs/hmi-engine/widgets-basic',
    'docs/hmi-engine/widgets-basic',
  ])
  assert.deepEqual(__test__.stripRootRelativeVariants('docs/index.md'), ['docs/index.md'])
  // UNC（//server/…）与 Windows 盘符不产生变体
  assert.deepEqual(__test__.stripRootRelativeVariants('\\\\server\\share\\a.md'), ['\\\\server\\share\\a.md'])
  assert.deepEqual(__test__.stripRootRelativeVariants('D:\\repo\\a.md'), ['D:\\repo\\a.md'])
})

test('resolveCandidatePath resolves /rooted folder paths against workspaceRoot (Windows)', async () => {
  // 图中场景：聊天里的 `/docs/hmi-engine/widgets-basic`。Windows 上
  // path.resolve(workspaceRoot, '/docs/…') 会丢 base 解析到盘符根 ——
  // 去斜杠变体让它命中 <workspace>/docs/…。
  const dirTarget = 'D:\\repo\\docs\\hmi-engine\\widgets-basic'
  const result = await __test__.resolveCandidatePath({
    rawText: '/docs/hmi-engine/widgets-basic',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize(dirTarget),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'workspace-relative')
  assert.equal(result.rawText, '/docs/hmi-engine/widgets-basic')
  assert.equal(normalize(result.filePath), normalize(dirTarget))
})

test('resolveCandidatePath resolves /rooted paths against cwd when workspace misses', async () => {
  const dirTarget = 'D:\\repo\\src\\docs\\hmi-engine\\widgets-basic'
  const result = await __test__.resolveCandidatePath({
    rawText: '/docs/hmi-engine/widgets-basic',
    workspaceRoot: 'D:\\other',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize(dirTarget),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'cwd-relative')
  assert.equal(normalize(result.filePath), normalize(dirTarget))
})

test('pickDirectoryFallbackMatches derives candidate dirs from files under them', () => {
  assert.deepEqual(
    __test__.pickDirectoryFallbackMatches(
      ['app/docs/hmi-engine/widgets-basic/page.tsx', 'app/docs/hmi-engine/widgets-basic/tab.mdx'],
      'docs/hmi-engine/widgets-basic',
    ),
    ['app/docs/hmi-engine/widgets-basic'],
  )
  // 候选在根下
  assert.deepEqual(
    __test__.pickDirectoryFallbackMatches(['docs/a.md', 'src/docs/a.md'], '/docs'),
    ['docs', 'src/docs'],
  )
  // 文件不落在候选目录之下 → 无匹配
  assert.deepEqual(
    __test__.pickDirectoryFallbackMatches(['docs/index.md', 'README.md'], 'docs/widgets-form'),
    [],
  )
})

test('resolveCandidatePath derives a folder location from files inside it', async () => {
  // 文件夹不在 workspace 根下（如 Next.js 的 app/docs/…），rg 只列得出其下文件
  const result = await __test__.resolveCandidatePath({
    rawText: 'docs/hmi-engine/widgets-basic',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: () => false,
    searchFiles: async () => ({
      ok: true,
      files: [
        'app/docs/hmi-engine/widgets-basic/page.tsx',
        'app/docs/hmi-engine/widgets-basic/tab.mdx',
        'README.md',
      ],
      suggestions: [],
    }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'rg-directory-fallback')
  assert.equal(normalize(result.filePath), normalize('D:\\repo\\app\\docs\\hmi-engine\\widgets-basic'))
})

test('resolveCandidatePath prefers an exact file match over directory derivation', async () => {
  const result = await __test__.resolveCandidatePath({
    rawText: 'docs/hmi-engine/widgets-basic',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: () => false,
    searchFiles: async () => ({
      ok: true,
      files: ['docs/hmi-engine/widgets-basic', 'app/docs/hmi-engine/widgets-basic/page.tsx'],
      suggestions: [],
    }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'rg-fallback')
  assert.equal(normalize(result.filePath), normalize('D:\\repo\\docs\\hmi-engine\\widgets-basic'))
})

test('resolveCandidatePath reports ambiguity when a folder name matches several dirs', async () => {
  const result = await __test__.resolveCandidatePath({
    rawText: '/docs',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: () => false,
    searchFiles: async () => ({
      ok: true,
      files: ['docs/index.md', 'app/docs/index.md'],
      suggestions: [],
    }),
  })

  assert.equal(result.ok, false)
  assert.equal(result.reason, 'multiple-matches')
  assert.deepEqual(result.matches, ['docs', 'app/docs'])
})

test('openDocumentCandidate opens resolved folders with the system default', async () => {
  // 文件夹 → system-default → shell.openPath 在资源管理器中打开；绝不进 md/text viewer
  const dirTarget = 'D:\\repo\\docs\\hmi-engine\\widgets-basic'
  const payloads = []
  const opened = []
  const result = await openDocumentCandidate({
    rawText: '/docs/hmi-engine/widgets-basic',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo\\src',
    pathExists: (value) => normalize(value) === normalize(dirTarget),
    statPath: (value) => {
      if (normalize(value) !== normalize(dirTarget)) throw new Error('missing path')
      return { isDirectory: () => true }
    },
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => payloads.push(payload),
    openWithDefault: async (filePath) => {
      opened.push(filePath)
      return ''
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'system-default')
  assert.equal(payloads.length, 0)
  assert.equal(opened.length, 1)
  assert.equal(normalize(opened[0]), normalize(dirTarget))
})

test('openDocumentCandidate routes extension-named directories to system default', async () => {
  // 目录名带 .md 扩展名：stat 判定优先于 inferOpenMode，不得误进 mdViewer
  const dirTarget = 'D:\\repo\\docs\\changelog.md'
  const payloads = []
  const opened = []
  const result = await openDocumentCandidate({
    rawText: 'docs/changelog.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: (value) => normalize(value) === normalize(dirTarget),
    statPath: (value) => {
      if (normalize(value) !== normalize(dirTarget)) throw new Error('missing path')
      return { isDirectory: () => true }
    },
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => payloads.push(payload),
    openWithDefault: async (filePath) => {
      opened.push(filePath)
      return ''
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'system-default')
  assert.equal(payloads.length, 0)
  assert.equal(opened.length, 1)
  assert.equal(normalize(opened[0]), normalize(dirTarget))
})

test('openDocumentCandidate still opens plain markdown files in the md viewer', async () => {
  // 回归：普通文件 stat 为 file → 照旧按扩展名路由
  const fileTarget = 'D:\\repo\\docs\\index.md'
  const payloads = []
  const result = await openDocumentCandidate({
    rawText: 'docs/index.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: (value) => normalize(value) === normalize(fileTarget),
    statPath: (value) => {
      if (normalize(value) !== normalize(fileTarget)) throw new Error('missing path')
      return { isDirectory: () => false }
    },
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => payloads.push(payload),
    openWithDefault: async () => '',
  })

  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'mdViewer')
  assert.equal(payloads.length, 1)
})

test('resolveCandidatePath retries fallback search with noIgnore when the first round misses', async () => {
  // 生成物目录常被 .gitignore 挡住：首轮（尊重 ignore）落空 → 第二轮 noIgnore 命中
  const calls = []
  const result = await __test__.resolveCandidatePath({
    rawText: 'docs/hmi-engine/widgets-basic',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: () => false,
    searchFiles: async (options = {}) => {
      calls.push({ noIgnore: Boolean(options.noIgnore) })
      if (options.noIgnore) {
        return { ok: true, files: ['app/docs/hmi-engine/widgets-basic/page.tsx'], suggestions: [] }
      }
      return { ok: true, files: ['README.md'], suggestions: [] }
    },
  })

  assert.deepEqual(calls, [{ noIgnore: false }, { noIgnore: true }])
  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'rg-directory-fallback')
  assert.equal(normalize(result.filePath), normalize('D:\\repo\\app\\docs\\hmi-engine\\widgets-basic'))
})

test('resolveCandidatePath skips the noIgnore retry when the first round already matched', async () => {
  const calls = []
  const result = await __test__.resolveCandidatePath({
    rawText: 'docs/hmi-engine/widgets-basic',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: () => false,
    searchFiles: async (options = {}) => {
      calls.push({ noIgnore: Boolean(options.noIgnore) })
      return { ok: true, files: ['app/docs/hmi-engine/widgets-basic/page.tsx'], suggestions: [] }
    },
  })

  assert.deepEqual(calls, [{ noIgnore: false }])
  assert.equal(result.ok, true)
  assert.equal(result.matchType, 'rg-directory-fallback')
})

test('resolveCandidatePath not-found result carries searchBase for the renderer toast', async () => {
  const withContext = await __test__.resolveCandidatePath({
    rawText: '/docs/hmi-engine/widgets-basic',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: () => false,
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })
  assert.equal(withContext.ok, false)
  assert.equal(withContext.reason, 'not-found')
  assert.equal(withContext.searchBase, 'D:\\repo')

  const withoutContext = await __test__.resolveCandidatePath({
    rawText: '/docs/hmi-engine/widgets-basic',
    workspaceRoot: '',
    cwd: '',
    pathExists: () => false,
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })
  assert.equal(withoutContext.ok, false)
  assert.equal(withoutContext.reason, 'not-found')
  assert.equal(withoutContext.searchBase, '')
})

// ── 路径右键菜单动作（runDocumentCandidateAction）──

test('runDocumentCandidateAction copy-path writes the resolved absolute path', async () => {
  const { runDocumentCandidateAction } = require('../electron/mainModules/documentLocator')
  const absolutePath = 'D:\\repo\\docs\\index.md'
  const writes = []
  const result = await runDocumentCandidateAction({
    rawText: absolutePath,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    action: 'copy-path',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    writeClipboardText: async (text) => { writes.push(text) },
  })
  assert.equal(result.ok, true)
  assert.equal(result.action, 'copy-path')
  assert.equal(writes.length, 1)
  assert.equal(normalize(writes[0]), normalize(absolutePath))
})

test('runDocumentCandidateAction blocks UNC candidates from agent messages before resolving', async () => {
  const { runDocumentCandidateAction } = require('../electron/mainModules/documentLocator')
  let resolveCalled = false
  const result = await runDocumentCandidateAction({
    rawText: '\\\\evil-host\\share\\payload.txt',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    action: 'copy-path',
    resolveCandidate: async () => { resolveCalled = true; return { ok: true, filePath: 'x' } },
    pathExists: () => { throw new Error('UNC must never hit the filesystem') },
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'blocked-network-path')
  assert.equal(resolveCalled, false)
})

test('runDocumentCandidateAction copy-file delegates to copyFilesToClipboard with resolved path', async () => {
  const { runDocumentCandidateAction } = require('../electron/mainModules/documentLocator')
  const absolutePath = 'D:\\repo\\dist\\app.png'
  const copied = []
  const result = await runDocumentCandidateAction({
    rawText: absolutePath,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    action: 'copy-file',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    copyFilesToClipboard: async (paths) => { copied.push(paths); return { ok: true } },
  })
  assert.equal(result.ok, true)
  assert.equal(copied.length, 1)
  assert.equal(normalize(copied[0][0]), normalize(absolutePath))
})

test('runDocumentCandidateAction copy-file propagates unsupported-platform', async () => {
  const { runDocumentCandidateAction } = require('../electron/mainModules/documentLocator')
  const absolutePath = 'D:\\repo\\dist\\app.png'
  const result = await runDocumentCandidateAction({
    rawText: absolutePath,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    action: 'copy-file',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    copyFilesToClipboard: async () => ({ ok: false, reason: 'unsupported-platform' }),
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'unsupported-platform')
})

test('runDocumentCandidateAction reveal-in-folder calls showItemInFolder', async () => {
  const { runDocumentCandidateAction } = require('../electron/mainModules/documentLocator')
  const absolutePath = 'D:\\repo\\docs\\index.md'
  const revealed = []
  const result = await runDocumentCandidateAction({
    rawText: absolutePath,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    action: 'reveal-in-folder',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    showItemInFolder: (filePath) => { revealed.push(filePath) },
  })
  assert.equal(result.ok, true)
  assert.equal(revealed.length, 1)
  assert.equal(normalize(revealed[0]), normalize(absolutePath))
})

test('runDocumentCandidateAction propagates not-found with searchBase', async () => {
  const { runDocumentCandidateAction } = require('../electron/mainModules/documentLocator')
  const result = await runDocumentCandidateAction({
    rawText: 'docs/missing-file.md',
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    source: 'agent-message',
    action: 'copy-path',
    pathExists: () => false,
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    writeClipboardText: async () => { throw new Error('must not be called') },
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'not-found')
  assert.equal(result.searchBase, 'D:\\repo')
})

test('runDocumentCandidateAction rejects empty candidates and unknown actions', async () => {
  const { runDocumentCandidateAction } = require('../electron/mainModules/documentLocator')
  const empty = await runDocumentCandidateAction({ rawText: '', action: 'copy-path' })
  assert.equal(empty.ok, false)
  assert.equal(empty.reason, 'empty-candidate')

  const unknown = await runDocumentCandidateAction({
    rawText: 'D:\\repo\\docs\\index.md',
    action: 'execute',
    pathExists: () => true,
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
  })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.reason, 'unknown-action')
})

// ── 行号定位：openDocumentCandidate 的 line 提取与透传 ──

test('openDocumentCandidate extracts trailing line from rawText when line arg missing', async () => {
  const { openDocumentCandidate } = require('../electron/mainModules/documentLocator')
  const payloads = []
  const absolutePath = 'D:\\repo\\src\\app.js'
  const result = await openDocumentCandidate({
    rawText: `${absolutePath}:42`,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => { payloads.push(payload) },
  })
  assert.equal(result.ok, true)
  assert.equal(payloads.length, 1)
  assert.equal(payloads[0].line, 42)
})

test('openDocumentCandidate explicit line arg wins over rawText suffix', async () => {
  const { openDocumentCandidate } = require('../electron/mainModules/documentLocator')
  const payloads = []
  const absolutePath = 'D:\\repo\\src\\app.js'
  await openDocumentCandidate({
    rawText: `${absolutePath}:42`,
    line: 100,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => { payloads.push(payload) },
  })
  assert.equal(payloads[0].line, 100)
})

test('openDocumentCandidate invalid line hints fall back to rawText suffix then 0', async () => {
  const { openDocumentCandidate } = require('../electron/mainModules/documentLocator')
  const absolutePath = 'D:\\repo\\docs\\index.md'
  const run = async (line) => {
    const payloads = []
    await openDocumentCandidate({
      rawText: `${absolutePath}:7`,
      line,
      workspaceRoot: 'D:\\repo',
      cwd: 'D:\\repo',
      pathExists: (value) => normalize(value) === normalize(absolutePath),
      searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
      openMdPayload: async (payload) => { payloads.push(payload) },
    })
    return payloads[0]
  }
  // 非法显式值（0/-1/NaN/超界）→ 回落到 rawText 尾缀 7
  for (const bad of [0, -1, NaN, 1e8]) {
    const payload = await run(bad)
    assert.equal(payload.line, 7, `line=${String(bad)} should fall back to rawText suffix`)
  }
  // '42' 经 Number 强转为 42：宽松归一化，字符串守门在 mdRouting 白名单
  assert.equal((await run('42')).line, 42)
  // 无任何行号来源 → 0（viewer 侧零值不触发定位）
  const payloads = []
  await openDocumentCandidate({
    rawText: absolutePath,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async (payload) => { payloads.push(payload) },
  })
  assert.equal(payloads[0].line, 0)
})

test('openDocumentCandidate system-default branch ignores line hint', async () => {
  const { openDocumentCandidate } = require('../electron/mainModules/documentLocator')
  const absolutePath = 'D:\\repo\\dist\\archive.zip'
  const opened = []
  const result = await openDocumentCandidate({
    rawText: `${absolutePath}:42`,
    line: 42,
    workspaceRoot: 'D:\\repo',
    cwd: 'D:\\repo',
    pathExists: (value) => normalize(value) === normalize(absolutePath),
    searchFiles: async () => ({ ok: true, files: [], suggestions: [] }),
    openMdPayload: async () => { throw new Error('must not be called') },
    openWithDefault: async (filePath) => { opened.push(filePath); return '' },
  })
  assert.equal(result.ok, true)
  assert.equal(result.openMode, 'system-default')
  assert.equal(opened.length, 1)
})

test('extractCandidateLine / normalizeLineHint boundaries', () => {
  const { extractCandidateLine, normalizeLineHint } = require('../electron/mainModules/documentLocator').__test__
  assert.equal(extractCandidateLine('D:\\x\\a.js:42'), 42)
  assert.equal(extractCandidateLine('src/app.js:42:10'), 42)
  assert.equal(extractCandidateLine('src/app.js:42-58'), 42)
  assert.equal(extractCandidateLine('src/app.js'), 0)
  assert.equal(extractCandidateLine('D:42'), 42, 'bare drive-letter parses like renderer (isolated by candidate regex upstream)')
  assert.equal(extractCandidateLine('`src/app.js:42`'), 42, 'surrounding quotes are stripped')
  assert.equal(extractCandidateLine('a.js:9999999'), 9999999, '7-digit suffix parses at MAX_LINE_NUMBER')
  assert.equal(extractCandidateLine('a.js:99999999'), 0, '8-digit suffix exceeds \\d{1,7} and does not match (renderer parity)')
  assert.equal(normalizeLineHint(42), 42)
  assert.equal(normalizeLineHint(1.5), 1)
  assert.equal(normalizeLineHint(0), 0)
  assert.equal(normalizeLineHint(-3), 0)
  assert.equal(normalizeLineHint('42'), 42, 'numeric strings coerce (string gate lives in mdRouting whitelist)')
  assert.equal(normalizeLineHint(NaN), 0)
  assert.equal(normalizeLineHint(1e8), 0)
})

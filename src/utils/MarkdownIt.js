import MarkdownIt from "markdown-it";
import markdownItMermaid from "@DatatracCorporation/markdown-it-mermaid";
import hljs from "highlight.js";
import { useMitt } from "./mitt.js";
import { markdownItLocalPathPlugin } from "@mindcraft/agent/render";
import { markdownItSourceLinePlugin } from "./markdownSourceLinePlugin.js";

const mitt = useMitt();

const IMAGE_SRC_PASSTHROUGH_RE = /^(?:https?:|data:|blob:|mailto:|javascript:|about:)/i;
const WINDOWS_ABSOLUTE_PATH_RE = /^\/?[a-zA-Z]:\//;

// 查询串/锚点只从最后一个路径段分离：目录名里的 # 仍按文件名字符编码。
function splitImagePathSuffix(value) {
  const lastSlash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
  const candidates = [];
  for (let index = lastSlash + 1; index < value.length; index += 1) {
    const char = value[index];
    if (char !== '?' && char !== '#') continue;
    if (char === '#') {
      const segmentBeforeMark = value.slice(lastSlash + 1, index);
      const remainder = value.slice(index + 1);
      // b#c.png 中的 # 属于文件名；b.png#preview 中的 # 才是锚点。
      if (!segmentBeforeMark.includes('.') && /\.[a-z0-9]{1,10}(?:[?#]|$)/i.test(remainder)) continue;
    }
    candidates.push(index);
    break;
  }
  const suffixIndex = candidates.length ? candidates[0] : -1;
  return suffixIndex < 0
    ? { path: value, suffix: '' }
    : { path: value.slice(0, suffixIndex), suffix: value.slice(suffixIndex) };
}

function normalizeFilePathSegments(segments) {
  const normalized = [];
  for (const segment of segments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      normalized.pop();
      continue;
    }
    normalized.push(segment);
  }
  return normalized;
}

function normalizeAbsoluteFilePath(value) {
  const pathValue = String(value || '').replace(/\\/g, '/');
  if (WINDOWS_ABSOLUTE_PATH_RE.test(pathValue)) {
    const withoutLeadingSlash = pathValue.replace(/^\//, '');
    const drive = withoutLeadingSlash.slice(0, 2);
    const segments = normalizeFilePathSegments(withoutLeadingSlash.slice(3).split('/'));
    return `${drive}/${segments.join('/')}`;
  }
  if (pathValue.startsWith('/')) {
    return `/${normalizeFilePathSegments(pathValue.split('/')).join('/')}`;
  }
  return '';
}

// encodeURIComponent 负责空格、中文、# 等字符；已有 %XX 不二次编码。
function encodeImagePathSegment(segment) {
  return encodeURIComponent(segment).replace(/%25([0-9a-f]{2})/gi, '%$1');
}

function absolutePathToFileUrl(value) {
  const normalized = normalizeAbsoluteFilePath(value);
  if (!normalized) return '';
  const encoded = normalized.split('/').map((segment, index) => {
    // Windows 盘符的冒号属于 URL 路径语法，不能编码。
    if (/^[a-zA-Z]:$/.test(segment) && (index === 0 || index === 1)) return segment;
    return encodeImagePathSegment(segment);
  }).join('/');
  return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}

/**
 * 将 Markdown/HTML 图片地址解析为可加载的 file URL。
 * 纯内存实现：不访问文件系统，也不发起同步 IPC。
 */
export function resolveMarkdownImageSrc(rawSrc, baseFilePath = '') {
  const src = String(rawSrc || '').trim();
  if (!src || IMAGE_SRC_PASSTHROUGH_RE.test(src) || src.startsWith('//')) return src;

  const { path: rawPath, suffix } = splitImagePathSuffix(src);
  if (/^file:\/\//i.test(src)) {
    const normalizedUrl = rawPath.replace(/\\/g, '/');
    const rest = normalizedUrl.replace(/^file:\/\//i, '');
    const absoluteUrl = absolutePathToFileUrl(rest);
    if (absoluteUrl) return `${absoluteUrl}${suffix}`;
    return `file://${rest.split('/').map(encodeImagePathSegment).join('/')}${suffix}`;
  }

  const normalizedBase = normalizeAbsoluteFilePath(baseFilePath);
  const baseIsWindows = /^[a-zA-Z]:\//.test(normalizedBase);
  const rawIsWindows = WINDOWS_ABSOLUTE_PATH_RE.test(rawPath.replace(/\\/g, '/'));
  if (rawIsWindows || (rawPath.startsWith('/') && !baseIsWindows)) {
    return `${absolutePathToFileUrl(rawPath)}${suffix}`;
  }
  if (!normalizedBase) return src;

  const baseDirectory = normalizedBase.slice(0, normalizedBase.lastIndexOf('/') + 1);
  const relativePath = baseIsWindows && rawPath.startsWith('/')
    ? rawPath.replace(/^\/+/, '')
    : rawPath;
  const resolved = absolutePathToFileUrl(`${baseDirectory}${relativePath}`);
  return resolved ? `${resolved}${suffix}` : src;
}

// 代码高亮
const md_ = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: false,
  highlight: function (str, lang) {
    let html = "";
    if (lang && hljs.getLanguage(lang)) {
      try {
        const preCode = hljs.highlight(str, {
          language: lang,
          ignoreIllegals: true,
        }).value;
        const lines = preCode.split(/\n/).slice(0, -1);
        html = lines
          .map((item, index) => {
            return (
              '<li><span class="line-num" data-line="' +
              (index + 1) +
              '"></span>' +
              item +
              "</li>"
            );
          })
          .join("");
      } catch (__) {}
    }
    if (!html) {
      const preCode = md_.utils.escapeHtml(str);
      const lines = preCode.split(/\n/).slice(0, -1);
      html = lines
        .map((item, index) => {
          return (
            '<li><span class="line-num" data-line="' +
            (index + 1) +
            '"></span>' +
            item +
            "</li>"
          );
        })
        .join("");
    }
    html = "<ol>" + html + "</ol>";
    // 将代码块内的 $ 转为 HTML 实体，防止 KaTeX 误解析
    html = html.replace(/\$/g, '&#36;').replace(/\\/g, '&#92;');
    // 添加 "run" 按钮
    const runButton =
      lang.trim() === "html"
        ? `<button class="run-btn" data-code="${md_.utils.escapeHtml(
            str
          )}">Run</button>`
        : "";
    return (
      '<div class="code-block"><div class="header"><b class="name">' +
      lang.trim() +
      '</b><div class="button-group"><button class="copy-btn" data-clipboard-text="' +
      md_.utils.escapeHtml(str) +
      '">Copy</button>' +
      runButton +
      '</div></div><pre class="hljs"><code>' +
      html +
      "</code></pre></div>"
    );
  },
});
md_.use(markdownItMermaid);
md_.use(markdownItLocalPathPlugin);
// 源行映射（data-source-line）：文档查看器行号定位用；链尾注册，
// 在 local-path linkify 改写 children 之后仍只加块级 attr，零冲突。
md_.use(markdownItSourceLinePlugin);

const slugify = (text) =>
  String(text || "")
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^\w\u4e00-\u9fa5\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");

const defaultHeadingOpen =
  md_.renderer.rules.heading_open ||
  function (tokens, idx, options, env, self) {
    return self.renderToken(tokens, idx, options);
  };

md_.renderer.rules.heading_open = function (tokens, idx, options, env, self) {
  const inlineToken = tokens[idx + 1];
  if (inlineToken?.type === "inline") {
    const slug = slugify(inlineToken.content);
    if (slug) tokens[idx].attrSet("id", slug);
  }
  return defaultHeadingOpen(tokens, idx, options, env, self);
};

md_.renderer.rules.bullet_list_open = function (tokens, idx, options, env, self) {
  const next = tokens[idx + 1];
  if (next?.type === "list_item_open" && /^\[[ xX]\]\s/.test(next.markup || "")) {
    tokens[idx].attrJoin("class", "md-task-list");
  }
  return self.renderToken(tokens, idx, options);
};

const defaultListItemOpen =
  md_.renderer.rules.list_item_open ||
  function (tokens, idx, options, env, self) {
    return self.renderToken(tokens, idx, options);
  };

md_.core.ruler.after("inline", "mindcraft-task-list", (state) => {
  for (const token of state.tokens) {
    if (token.type !== "inline" || !Array.isArray(token.children) || !token.children.length) continue;
    const first = token.children[0];
    if (!first || first.type !== "text") continue;
    const match = first.content.match(/^\[([ xX])\]\s+/);
    if (!match) continue;
    first.content = first.content.slice(match[0].length);
    token.children.unshift(Object.assign(new state.Token("html_inline", "", 0), {
      content: `<input class="md-task-checkbox" type="checkbox" disabled${match[1].toLowerCase() === "x" ? " checked" : ""}>`
    }));
    token.meta = token.meta || {};
    token.meta.isTaskItem = true;
    token.meta.isTaskChecked = match[1].toLowerCase() === "x";
  }
});

md_.renderer.rules.list_item_open = function (tokens, idx, options, env, self) {
  const next = tokens[idx + 2];
  if (next?.type === "inline" && next.meta?.isTaskItem) {
    tokens[idx].attrJoin("class", next.meta.isTaskChecked ? "md-task-item is-checked" : "md-task-item");
  }
  return defaultListItemOpen(tokens, idx, options, env, self);
};

// run 事件监听器
function debounce(func, wait) {
  let timeout;
  return function(...args) {
    const context = this;
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(context, args), wait);
  };
}
if (typeof document !== 'undefined') {
document.addEventListener("click", debounce(function (event) {
  // if (event.target && event.target.classList.contains("run-btn")) {
  //   const code = event.target.getAttribute("data-code");
  //   // // 触发事件并传递代码内容
  //   // mitt.emit('run-button-clicked', code);
  //   // // 打开
  //   // mitt.emit("OpenDrawer");
  //   mitt.emit("run-button-clicked", code);
  // }
  if (event.target && event.target.classList.contains("run-btn")) {
    const code = event.target.getAttribute("data-code");
    window.electronAPI.openCodeWin({
      type: 'html',
      title: 'HTML运行结果',
      codeData: code,
    })
  }
}, 300));
}

// 添加钩子处理 img 标签
md_.renderer.rules.image = function (tokens, idx, options, env, self) {
  const token = tokens[idx];
  const src = token.attrGet('src');
  const resolvedSrc = resolveMarkdownImageSrc(src, env?.filePath || '');
  if (resolvedSrc !== src) token.attrSet('src', resolvedSrc);
  token.attrSet('loading', 'lazy');
  token.attrSet('style', 'max-width: 100%;');
  return self.renderToken(tokens, idx, options);
};

const HTML_IMAGE_TAG_RE = /<img\b[^>]*>/gi;
const HTML_IMAGE_SRC_RE = /(\bsrc\s*=\s*)(["'])([\s\S]*?)\2/i;

function resolveHtmlImageSources(content, filePath) {
  return String(content || '').replace(HTML_IMAGE_TAG_RE, tag =>
    tag.replace(HTML_IMAGE_SRC_RE, (match, prefix, quote, src) => {
      const resolved = resolveMarkdownImageSrc(src, filePath);
      return resolved === src ? match : `${prefix}${quote}${resolved}${quote}`;
    })
  );
}

// 原生 HTML 图片与 Markdown 图片走同一路径解析；只处理 HTML token，
// fence/code_block/code_inline 中的示例代码保持原文。
md_.core.ruler.push('mindcraft-resolve-html-img', (state) => {
  const filePath = state.env?.filePath || '';
  const resolveToken = (token) => {
    if (token.type === 'html_block' || token.type === 'html_inline') {
      token.content = resolveHtmlImageSources(token.content, filePath);
    }
  };
  for (const token of state.tokens) {
    resolveToken(token);
    if (token.type === 'inline' && Array.isArray(token.children)) {
      token.children.forEach(resolveToken);
    }
  }
});

// 正则
export const renderHtml = (markdown, { filePath = '' } = {}) => {
  if (!markdown) return '';
  // 保护各种公式格式，防止 MarkdownIt 破坏内容
  const blocks = [];
  const protect = (match) => {
    blocks.push(match);
    return `@@BLOCK_${blocks.length - 1}@@`;
  };
  let protected_ = markdown
    .replace(/\$\$[\s\S]*?\$\$/g, protect)         // $$...$$  块级
    .replace(/\\\[[\s\S]*?\\\]/g, protect)          // \[...\]  块级
    .replace(/\\\([\s\S]*?\\\)/g, protect)          // \(...\)  行内
    .replace(/\$(?!\$)([^\n$]+?)\$/g, protect);     // $...$    行内（不跨行）
  let rendered = md_.render(protected_, { filePath });
  // 还原公式占位符
  rendered = rendered.replace(/@@BLOCK_(\d+)@@/g, (_, i) => blocks[+i]);
  return rendered;
};

export const codeBlockRegex = (markdown) => {
  const codeBlockRegex = /```[\s\S]*?```/;
  const regex = /https?:\/\/[^\s]+/;
  return codeBlockRegex.test(markdown) || regex.test(markdown);
};

export const htmlTagRegex = (text) => {
  const regex = /<\/?[a-zA-Z][\w-]*(\s+[^>]*?)?>/;
  return regex.test(text);
};

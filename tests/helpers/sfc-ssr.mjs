import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc')
const { createSSRApp, h } = require('vue')
const { renderToString } = require('vue/server-renderer')

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8')
}

export function loadLocales() {
  return {
    zh: JSON.parse(read('src/locales/zh-CN.json')),
    en: JSON.parse(read('src/locales/en.json')),
  }
}

export function lookup(dict, key) {
  return key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), dict)
}

export function translateWith(locales, lang) {
  return (key, values = {}) => {
    let text = String(lookup(locales[lang], key) ?? key)
    for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value))
    return text
  }
}

function rewriteImports(code, modules = {}) {
  let out = code.replace(
    /import\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["'];?/g,
    (_, names, specifier) => {
      const bindings = names.replace(/\s+as\s+/g, ': ').replace(/\s+/g, ' ').trim()
      const target = Object.prototype.hasOwnProperty.call(modules, specifier)
        ? `__modules[${JSON.stringify(specifier)}]`
        : `require(${JSON.stringify(specifier)})`
      return `const { ${bindings} } = ${target};`
    },
  )
  out = out.replace(
    /import\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["'];?/g,
    (_, name, specifier) => {
      const target = Object.prototype.hasOwnProperty.call(modules, specifier)
        ? `__modules[${JSON.stringify(specifier)}]`
        : `require(${JSON.stringify(specifier)})`
      return `const ${name} = ${target};`
    },
  )
  out = out.replace(
    /import\s*["']([^"']+)["'];?/g,
    (_, specifier) => (Object.prototype.hasOwnProperty.call(modules, specifier)
      ? `void __modules[${JSON.stringify(specifier)}];`
      : `require(${JSON.stringify(specifier)});`),
  )
  return out
}

/**
 * Compile an SFC (script setup + inline template) into a component object that SSR can render.
 * `modules` lets tests stub/replace named imports (e.g. vue-i18n, relative utils).
 */
export function loadSfc(relative, id, modules = {}) {
  const filename = path.join(ROOT, relative)
  const source = fs.readFileSync(filename, 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  if (errors?.length) throw new Error(`${relative} SFC parse errors: ${errors.map(e => e.message).join('; ')}`)
  const script = compileScript(descriptor, { id, inlineTemplate: true })
  const code = rewriteImports(script.content, modules).replace(/export default/, 'module.exports =')
  const module = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', '__modules', `${code}\nreturn module.exports;`)(require, module, modules)
  return { component: module.exports, descriptor, source, filename }
}

export function checkStyle(descriptor, filename, id) {
  for (const style of descriptor.styles) {
    const result = compileStyle({
      source: style.content,
      filename,
      id,
      scoped: Boolean(style.scoped),
      preprocessLang: style.lang || 'css',
    })
    if (result.errors?.length) {
      throw new Error(`${filename} style errors: ${result.errors.map(e => e.message || e).join('; ')}`)
    }
  }
}

export function checkTemplate(relative, id) {
  const filename = path.join(ROOT, relative)
  const source = fs.readFileSync(filename, 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  if (errors?.length) throw new Error(JSON.stringify(errors))
  const script = compileScript(descriptor, { id })
  const template = compileTemplate({
    source: descriptor.template.content,
    filename,
    id,
    compilerOptions: { bindingMetadata: script.bindings },
  })
  if (template.errors?.length) throw new Error(JSON.stringify(template.errors))
  return { descriptor, source, script, template }
}

export async function renderComponent(component, props = {}, { lang = 'zh', locales, slots = {}, modules = {} } = {}) {
  const dict = locales || loadLocales()
  const t = translateWith(dict, lang)
  const app = createSSRApp({ render: () => h(component, props, slots) })
  app.config.globalProperties.$t = t
  const ctx = {}
  const html = await renderToString(app, ctx)
  const teleported = ctx.teleports ? Object.values(ctx.teleports).join('') : ''
  return (html + teleported).replace(/<!--.*?-->/gs, '')
}

export function textOf(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

export function defineComponentFromSetup(setup, render = () => null, props = {}) {
  return { props, setup, render }
}

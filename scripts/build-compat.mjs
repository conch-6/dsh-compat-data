#!/usr/bin/env node
/**
 * 预计算「插件 ↔ 宿主版本」兼容性，产出 compat.json 挂在仓库里，供
 * dshmarket 浏览器端直接读取，不再由插件服务器现场计算。
 *
 * 判定逻辑直接复用官方 dshmarket@1.85.0 包里的编译产物，与服务器完全一致。
 * 宿主版本写死在 HOST_VERSION —— dsh 升级时改这一行、重跑工作流即可。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const HOST_VERSION = '0.2.2-rc.5' // ← dsh 升级时只改这里
const CONCURRENCY = Number(process.env.CONCURRENCY || 24)
const TIMEOUT_MS = 8000
const NPM_REGISTRY = 'https://registry.npmjs.org'
const DEPS_ROOT = process.env.DEPS_ROOT || process.cwd()

const depsRequire = createRequire(path.join(DEPS_ROOT, 'package.json'))

function resolvePkgFile(pkg, file) {
  const pkgJson = depsRequire.resolve(`${pkg}/package.json`)
  return path.join(path.dirname(pkgJson), file)
}

const dc = await import(pathToFileURL(resolvePkgFile('dshmarket', 'lib/discovery-compatibility.js')).href)
const { manifestFacts, deriveHostCompatibility } = dc
const { corePackageNames } = await import(pathToFileURL(resolvePkgFile('dshmarket', 'lib/check.js')).href)
const { NPM_NAME_RE, parseSourceUrl } = await import(pathToFileURL(resolvePkgFile('dshmarket', 'lib/sources.js')).href)

const HOST_PACKAGES = corePackageNames(null)
const catalog = JSON.parse(await fs.readFile(depsRequire.resolve('dsh-plugin-catalog/plugins.json'), 'utf8'))

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z.-]+)?$/

async function fetchJson(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: 'application/json', 'user-agent': 'dsh-compat-builder' },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json()
}

/** 与前端 hostCompatibilityKey() 完全一致的键。 */
function compatKey(plugin) {
  if (typeof plugin.npm === 'string' && plugin.npm !== '') {
    return NPM_NAME_RE.test(plugin.npm) ? plugin.npm : null
  }
  return parseSourceUrl(plugin.url) === null ? null : plugin.url
}

/** GitHub 源码插件：读选定 ref 下的 package.json（与服务器 githubManifest 一致）。 */
function githubRawUrl(source) {
  const parsed = parseSourceUrl(source.url)
  if (parsed === null) return null
  let ref = /\/tree\/([^/]+)\//.exec(source.url)?.[1] ?? 'HEAD'
  const tarball = typeof source.tarball === 'string' ? source.tarball : ''
  const release = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\//.exec(tarball)
  if (release && release[1].toLowerCase() === parsed.repo.toLowerCase()) ref = decodeURIComponent(release[2])
  if (ref === '' || ref.length > 256 || ref.split('/').some(p => p === '' || p === '.' || p === '..')) return null
  const file = parsed.subpath === null ? 'package.json' : `${parsed.subpath}/package.json`
  return `https://raw.githubusercontent.com/${parsed.repo}/${encodeURIComponent(ref)}/${file}`
}

async function factsFor(plugin) {
  const npm = typeof plugin.npm === 'string' && plugin.npm !== '' ? plugin.npm : null
  const version = typeof plugin.version === 'string' ? plugin.version.trim() : ''
  if (npm !== null && EXACT_VERSION.test(version)) {
    try {
      const manifest = await fetchJson(`${NPM_REGISTRY}/${encodeURIComponent(npm)}/${encodeURIComponent(version)}`)
      return manifestFacts(manifest)
    } catch {
      return null
    }
  }
  // npm 无精确版本 / 纯 GitHub 源码：读 catalog 自带的 release manifest，或 GitHub raw
  const release = plugin.releaseManifest
  if (release && typeof release === 'object') {
    const repo = parseSourceUrl(plugin.url)?.repo
    if (repo && release.tarball === plugin.tarball) {
      const facts = manifestFacts(release)
      return facts
    }
  }
  const rawUrl = githubRawUrl(plugin)
  if (rawUrl === null) return null
  try {
    return manifestFacts(await fetchJson(rawUrl))
  } catch {
    return null
  }
}

const ALL_PLUGINS = catalog.plugins
// LIMIT 仅用于本地冒烟测试；工作流不设，跑全量。
const limit = Number(process.env.LIMIT || 0)
const plugins = limit > 0 ? ALL_PLUGINS.slice(0, limit) : ALL_PLUGINS
const results = Object.create(null)
let cursor = 0
let done = 0
let compatible = 0
let incompatible = 0
let undeclared = 0
let unavailable = 0

async function worker() {
  while (cursor < plugins.length) {
    const plugin = plugins[cursor++]
    const key = compatKey(plugin)
    if (key === null) continue
    const facts = await factsFor(plugin)
    const verdict = deriveHostCompatibility(facts, HOST_VERSION, HOST_PACKAGES)
    results[key] = verdict
    done++
    if (verdict.status === 'compatible') compatible++
    else if (verdict.status === 'incompatible') incompatible++
    else if (verdict.basis === 'undeclared') undeclared++
    else unavailable++
    if (done % 500 === 0) console.log(`  ${done}/${plugins.length} ...`)
  }
}

console.log(`宿主版本: ${HOST_VERSION}`)
console.log(`目录版本: ${catalog.updated} (${plugins.length} 个插件)`)
console.log(`并发: ${CONCURRENCY}`)
const startedAt = Date.now()
await Promise.all(Array.from({ length: CONCURRENCY }, worker))

const output = {
  hostVersion: HOST_VERSION,
  generatedAt: new Date().toISOString(),
  catalogUpdated: catalog.updated,
  count: Object.keys(results).length,
  plugins: results,
}
const outPath = path.resolve('compat.json')
await fs.writeFile(outPath, JSON.stringify(output))
// 目录本体原样落盘（浏览器走 gh 代理直读，绕开 jsDelivr 不可达的场景）
await fs.copyFile(depsRequire.resolve('dsh-plugin-catalog/plugins.json'), path.resolve('catalog.json'))
const { size } = await fs.stat(outPath)
console.log(`完成: ${done} 条, 兼容性 ${compatible} / 不兼容 ${incompatible} / 未声明 ${undeclared} / 无法确认 ${unavailable}`)
console.log(`产出: ${outPath} (${(size / 1024 / 1024).toFixed(2)} MB, 耗时 ${((Date.now() - startedAt) / 1000).toFixed(0)}s)`)

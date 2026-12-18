// Entry seams that let API-08 fixture checks connect to later deliveries:
// API-02 samples, API-04/05 shared board adapter, API-06/07 plugin packages.
//
// Explicit-artifact contract (API-08-prep reverification):
//   - When a path is explicitly requested (CLI flag or SKYLORE_* env var), ONLY
//     that path is used. A missing or invalid artifact is reported as
//     missing/invalid and NEVER falls back to default candidates, the synthetic
//     fixture or the reference oracle.
//   - Default candidate probing is used only when no explicit path was given;
//     missing deliveries are reported as pending, never treated as verified.
//   - validateSample() here is only the lenient outer loader check. The formal
//     --api02 sample is read as a board snapshot and strictly validated by
//     support/formal-snapshot.mjs; it is never converted into the synthetic
//     Core query fixture shape.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

export const API02_CANDIDATES = [
  'api/samples/samples.json',
  'api/samples/index.json',
  'api/data/samples.json',
  'api/samples.json',
  'api/02/samples.json',
]

export function validateSample(data) {
  const errors = []
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return ['样例根必须是对象']
  }
  if (data.schema !== 'skylore-board-samples/v1') {
    errors.push('schema 必须为 skylore-board-samples/v1')
  }
  if (!Array.isArray(data.projects) || !data.projects.length) {
    errors.push('projects 必须是非空数组')
    return errors
  }
  for (const [pi, p] of data.projects.entries()) {
    if (!p || typeof p.projectId !== 'string') errors.push(`projects[${pi}].projectId 缺失`)
    if (!Array.isArray(p?.tasks)) errors.push(`projects[${pi}].tasks 必须是数组`)
    else for (const [ti, t] of p.tasks.entries()) {
      if (!t || typeof t.taskId !== 'string') errors.push(`projects[${pi}].tasks[${ti}].taskId 缺失`)
      if (!Array.isArray(t?.steps)) errors.push(`projects[${pi}].tasks[${ti}].steps 必须是数组`)
    }
  }
  return errors
}

function readSampleFile(path) {
  if (!existsSync(path)) {
    return { found: false, status: 'missing', errors: [`指定样例文件不存在: ${path}`], data: null }
  }
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    const errors = validateSample(data)
    if (errors.length) return { found: false, status: 'invalid', errors, data: null }
    return { found: true, status: 'ready', errors: [], data }
  } catch (e) {
    return { found: false, status: 'invalid', errors: [String(e.message || e)], data: null }
  }
}

export function loadApi02Sample(top = REPO_ROOT, explicitPath) {
  const envPath = process.env.SKYLORE_API02_SAMPLES
  const requested = explicitPath || envPath || null
  if (requested) {
    const path = resolve(requested)
    const out = readSampleFile(path)
    return {
      found: out.found, path: out.found ? path : path, data: out.data,
      errors: out.errors, status: out.status, searched: [path], explicit: true,
      requestedPath: path, fallbackUsed: false,
    }
  }
  const searched = []
  let firstInvalid = null
  for (const rel of API02_CANDIDATES) {
    const path = join(top, rel)
    searched.push(path)
    if (!existsSync(path)) continue
    const out = readSampleFile(path)
    if (out.found) {
      return {
        found: true, path, data: out.data, errors: [], status: 'ready',
        searched, explicit: false, requestedPath: null, fallbackUsed: false,
      }
    }
    if (!firstInvalid) firstInvalid = { path, errors: out.errors }
  }
  if (firstInvalid) {
    return {
      found: false, path: firstInvalid.path, data: null, errors: firstInvalid.errors,
      status: 'invalid', searched, explicit: false, requestedPath: null, fallbackUsed: false,
    }
  }
  return {
    found: false, path: null, data: null, errors: [], status: 'pending',
    searched, explicit: false, requestedPath: null, fallbackUsed: false,
  }
}

function isDir(path) {
  try { return statSync(path).isDirectory() } catch { return false }
}

export function detectPluginPackages(top = REPO_ROOT) {
  const codexCandidates = [
    'api/codex-plugin', 'api/codex', 'api/plugins/codex', 'api/plugins/skylore-board-codex',
  ]
  const harnessCandidates = [
    'api/harness-plugin', 'api/harness', 'api/plugins/harness', 'api/plugins/skylore-board-harness',
  ]
  function find(candidates, marker) {
    for (const rel of candidates) {
      const dir = join(top, rel)
      if (!isDir(dir)) continue
      if (marker(dir)) return { status: 'ready', path: dir, source: 'delivery' }
      return { status: 'incomplete', path: dir, source: 'delivery' }
    }
    return { status: 'pending', path: null, source: null }
  }
  const codex = find(codexCandidates, dir =>
    existsSync(join(dir, 'plugin.json')) ||
    existsSync(join(dir, '.codex-plugin', 'plugin.json')) ||
    existsSync(join(dir, 'marketplace.json')) ||
    existsSync(join(dir, 'manifest.json')))
  const harness = find(harnessCandidates, dir =>
    existsSync(join(dir, 'package.json')) ||
    existsSync(join(dir, 'cordis.patch.yml')) ||
    existsSync(join(dir, 'client.js')))
  // API-01 entry probes are recorded for context only; they are not API-06/07 deliveries.
  const entryOnly = []
  for (const rel of ['api/entry/codex', 'api/entry/harness']) {
    const dir = join(top, rel)
    if (isDir(dir)) entryOnly.push(dir)
  }
  return {
    codex: { ...codex, role: 'API-06 Codex 插件', verifiedInHost: false },
    harness: { ...harness, role: 'API-07 DeepSeek Harness 插件', verifiedInHost: false },
    entryOnly,
  }
}

export const BOARD_ADAPTER_CANDIDATES = [
  'api/board/adapter.mjs',
  'api/board/src/adapter.mjs',
  'api/shared/adapter.mjs',
  'api/shared/board-adapter.mjs',
  'api/adapters/board.mjs',
]

async function importAdapter(path) {
  if (!existsSync(path)) {
    return {
      found: false, path, status: 'missing', factory: null,
      error: `指定看板适配器文件不存在: ${path}`, searched: [path], explicit: true,
      requestedPath: path, fallbackUsed: false,
    }
  }
  try {
    const url = pathToFileURL(path).href + `?v=${Date.now()}`
    const mod = await import(url)
    const factory = mod.createBoard || mod.default
    if (typeof factory !== 'function') {
      return {
        found: false, path, status: 'invalid', factory: null,
        error: '模块必须导出 createBoard(gateway) 工厂函数', searched: [path], explicit: true,
        requestedPath: path, fallbackUsed: false,
      }
    }
    return {
      found: true, path, status: 'ready', factory, error: null,
      searched: [path], explicit: true, requestedPath: path, fallbackUsed: false,
    }
  } catch (e) {
    return {
      found: false, path, status: 'invalid', factory: null,
      error: String(e.message || e), searched: [path], explicit: true,
      requestedPath: path, fallbackUsed: false,
    }
  }
}

export async function loadBoardAdapter(top = REPO_ROOT, explicitPath) {
  const envPath = process.env.SKYLORE_BOARD_ADAPTER
  const requested = explicitPath || envPath || null
  if (requested) {
    const path = resolve(requested)
    return importAdapter(path)
  }
  const searched = []
  let firstInvalid = null
  for (const rel of BOARD_ADAPTER_CANDIDATES) {
    const path = join(top, rel)
    searched.push(path)
    if (!existsSync(path)) continue
    const out = await importAdapter(path)
    if (out.found) return { ...out, explicit: false, requestedPath: null, searched }
    if (!firstInvalid) firstInvalid = out
  }
  if (firstInvalid) {
    return {
      found: false, path: firstInvalid.path, status: 'invalid', factory: null,
      error: firstInvalid.error, searched, explicit: false, requestedPath: null,
      fallbackUsed: false,
    }
  }
  return {
    found: false, path: null, status: 'pending', factory: null, error: null,
    searched, explicit: false, requestedPath: null, fallbackUsed: false,
  }
}

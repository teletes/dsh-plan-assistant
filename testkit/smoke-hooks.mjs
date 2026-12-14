// Module-resolution hook for the apply() smoke probe: maps the bare
// `@deepseek-ai/dsh-tools` import to the installed DSH copy, the same package
// the running Host supplies through its peer resolution.
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const installDir = process.env.DSH_INSTALL_DIR
const TOOLS = installDir !== undefined
  ? pathToFileURL(path.join(path.dirname(installDir), 'dsh-tools', 'lib', 'index.js')).href
  : undefined

export async function resolve(specifier, context, next) {
  if (specifier === '@deepseek-ai/dsh-tools' && TOOLS !== undefined) return { url: TOOLS, shortCircuit: true }
  return next(specifier, context)
}

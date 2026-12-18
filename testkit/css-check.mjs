// Quick CSS sanity check for the panel stylesheet: extract the CSS template
// string, check brace balance, and list the rules matching a selector prefix.
import fs from 'node:fs'
const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const start = source.indexOf('const CSS = `') + 'const CSS = `'.length
const end = source.indexOf('\n`;', start)
const css = source.slice(start, end)
const lines = css.split('\n')
let depth = 0
let problems = 0
for (let index = 0; index < lines.length; index += 1) {
  const line = lines[index]
  const opens = (line.match(/\{/g) ?? []).length
  const closes = (line.match(/\}/g) ?? []).length
  depth += opens - closes
  if (depth < 0) { console.log('negative depth at css line ' + (index + 1) + ': ' + line.trim()); problems += 1; break }
  if (depth > 1) { console.log('depth ' + depth + ' at css line ' + (index + 1) + ': ' + line.trim()); problems += 1 }
}
console.log('final depth ' + depth + ', lines ' + lines.length + ', problems ' + problems)
const prefix = process.argv[2] ?? '.dsh-plan-st-method'
for (const [index, line] of lines.entries()) if (line.startsWith(prefix)) console.log((index + 1) + ': ' + line)

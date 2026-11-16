// Turbopack does not resolve NodeNext ".js" specifiers to ".ts" sources.
// Strip that suffix so the default extension list can find the TypeScript file.
module.exports = function rewriteTypeScriptJsSpecifiers(source) {
  return source
    .replace(/(from\s+["'][^"']+)\.js(["'])/g, "$1$2")
    .replace(/(import\(\s*["'][^"']+)\.js(["'])/g, "$1$2")
}

/*
  Author: Runor Ewhro
  description: the type of an imported .wasm file, which wrangler bundles as a compiled module.
*/

declare module '*.wasm' {
  const module: WebAssembly.Module
  export default module
}

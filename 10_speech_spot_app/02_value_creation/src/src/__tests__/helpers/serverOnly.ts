// vitest で `import 'server-only'` を当てる空のモジュール (vitest.config.ts の resolve.alias。#73)。
// Next の build では、Next が内に持つ server-only が使われ、ブラウザに配る側で import されると build が止まる。
export {};

// 桌面端没有 TS 源码，这里只检查版本号是否一致。
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const want = JSON.parse(read('../package.json')).version;
const conf = JSON.parse(read('../src-tauri/tauri.conf.json')).version;
const cargo = read('../src-tauri/Cargo.toml').match(/^version = "(.+)"/m)?.[1];
if (conf !== want || cargo !== want) {
  console.error(`版本不一致：package=${want} tauri=${conf} cargo=${cargo}`);
  process.exit(1);
}
console.log(`desktop ${want} ok`);

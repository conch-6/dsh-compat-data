# dsh-compat-data

「DSH 插件 ↔ 宿主版本」兼容性的预计算数据仓，供复刻版插件市场 [conch-6/dsh-market](https://github.com/conch-6/dsh-market) 的浏览器端直接读取——无需现场计算，服务器和浏览器都不用再算兼容性。

## 数据文件

- `compat.json` — 结构：`{ hostVersion, generatedAt, catalogUpdated, count, plugins: { <npm名或仓库URL>: <兼容性结论> } }`
- 每个结论形如 `{ status, basis, requirement, declarations }`，与 dshmarket 服务器的 `/dsh-market/discovery-compatibility` 返回完全一致。

## 浏览器读取地址（带 CORS）

```
https://cdn.jsdelivr.net/gh/conch-6/dsh-compat-data@main/compat.json
```

## 关于宿主版本

兼容性结论取决于宿主版本，本仓**只算一个写死的版本**（`scripts/build-compat.mjs` 顶部的 `HOST_VERSION`，当前 `0.2.2-rc.5`）。dsh 升级后改这一行并推送，工作流会自动重算并提交新的 `compat.json`。

## 计算逻辑

直接复用官方 `dshmarket@1.85.0` 包里的编译产物 `deriveHostCompatibility` / `manifestFacts`，保证与服务器判定一致。
